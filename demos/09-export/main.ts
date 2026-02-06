/**
 * Demo 09: Exportable Plot
 * Plot-like presentation with axes, legend, and PNG export
 */

import { quadtree, type Quadtree } from 'd3-quadtree';

const vertexShaderSource = `
  attribute vec2 a_position;
  attribute vec4 a_color;

  uniform vec2 u_resolution;
  uniform float u_pointSize;

  varying vec4 v_color;

  void main() {
    vec2 clipSpace = (a_position / u_resolution) * 2.0 - 1.0;
    clipSpace.y *= -1.0;
    gl_Position = vec4(clipSpace, 0.0, 1.0);
    gl_PointSize = u_pointSize;
    v_color = a_color;
  }
`;

const fragmentShaderSource = `
  precision mediump float;
  varying vec4 v_color;

  void main() {
    vec2 coord = gl_PointCoord - vec2(0.5);
    float dist = length(coord);
    float alpha = 1.0 - smoothstep(0.4, 0.5, dist);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(v_color.rgb, v_color.a * alpha);
  }
`;

const lineVertexShader = `
  attribute vec2 a_position;
  uniform vec2 u_resolution;

  void main() {
    vec2 clipSpace = (a_position / u_resolution) * 2.0 - 1.0;
    clipSpace.y *= -1.0;
    gl_Position = vec4(clipSpace, 0.0, 1.0);
  }
`;

const lineFragmentShader = `
  precision mediump float;
  uniform vec4 u_color;
  void main() {
    gl_FragColor = u_color;
  }
`;

interface DataPoint {
  index: number;
  lat: number;
  lon: number;
  time: number;
  heading: number;
  pitch: number;
  roll: number;
  mercX: number;
  mercY: number;
}

interface ViewState {
  centerX: number;
  centerY: number;
  zoom: number;
}

interface GLState {
  gl: WebGLRenderingContext;
  pointProgram: WebGLProgram;
  lineProgram: WebGLProgram;
  pointBuffers: { position: WebGLBuffer; color: WebGLBuffer };
  coastlineBuffer: WebGLBuffer;
}

type ColorField = 'time' | 'heading' | 'pitch' | 'roll' | 'lat';

// Mercator projection
function mercatorX(lon: number): number {
  return (lon + 180) / 360;
}

function mercatorY(lat: number): number {
  const latRad = lat * Math.PI / 180;
  const y = Math.log(Math.tan(Math.PI / 4 + latRad / 2));
  return (1 - y / Math.PI) / 2;
}

function inverseMercatorX(x: number): number {
  return x * 360 - 180;
}

function inverseMercatorY(y: number): number {
  const yNorm = (1 - 2 * y) * Math.PI;
  return Math.atan(Math.sinh(yNorm)) * 180 / Math.PI;
}

let points: DataPoint[] = [];
let pointColors: Float32Array;
let coastlinesX: Float32Array;
let coastlinesY: Float32Array;
let pointQuadtree: Quadtree<DataPoint>;
let colorField: ColorField = 'time';
let colorRange: { min: number; max: number } = { min: 0, max: 1 };

function createShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader)!);
  }
  return shader;
}

function createProgram(gl: WebGLRenderingContext, vs: string, fs: string): WebGLProgram {
  const program = gl.createProgram()!;
  gl.attachShader(program, createShader(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(program, createShader(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program)!);
  }
  return program;
}

function initGL(canvas: HTMLCanvasElement): GLState {
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: true,
    preserveDrawingBuffer: true  // Needed for export
  })!;

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  return {
    gl,
    pointProgram: createProgram(gl, vertexShaderSource, fragmentShaderSource),
    lineProgram: createProgram(gl, lineVertexShader, lineFragmentShader),
    pointBuffers: {
      position: gl.createBuffer()!,
      color: gl.createBuffer()!,
    },
    coastlineBuffer: gl.createBuffer()!,
  };
}

async function loadBinaryData(count: number): Promise<DataPoint[]> {
  const response = await fetch(`/data/points-${count}.bin`);
  const buffer = await response.arrayBuffer();
  const floats = new Float32Array(buffer);

  const points: DataPoint[] = [];
  const pointCount = floats.length / 6;

  for (let i = 0; i < pointCount; i++) {
    const lat = floats[i * 6 + 0];
    const lon = floats[i * 6 + 1];
    points.push({
      index: i,
      lat,
      lon,
      time: floats[i * 6 + 2] * 1000,
      heading: floats[i * 6 + 3],
      pitch: floats[i * 6 + 4],
      roll: floats[i * 6 + 5],
      mercX: mercatorX(lon),
      mercY: mercatorY(lat),
    });
  }

  return points;
}

function getFieldValue(p: DataPoint, field: ColorField): number {
  switch (field) {
    case 'time': return p.time;
    case 'heading': return p.heading;
    case 'pitch': return p.pitch;
    case 'roll': return p.roll;
    case 'lat': return p.lat;
  }
}

function generateColors(points: DataPoint[], field: ColorField): Float32Array {
  const colors = new Float32Array(points.length * 4);

  let min = Infinity, max = -Infinity;
  for (const p of points) {
    const v = getFieldValue(p, field);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  colorRange = { min, max };
  const range = max - min || 1;

  for (let i = 0; i < points.length; i++) {
    const t = (getFieldValue(points[i], field) - min) / range;
    const [r, g, b] = viridis(t);
    colors[i * 4] = r;
    colors[i * 4 + 1] = g;
    colors[i * 4 + 2] = b;
    colors[i * 4 + 3] = 0.85;
  }

  return colors;
}

// Viridis colormap (perceptually uniform, good for presentations)
function viridis(t: number): [number, number, number] {
  // Simplified viridis approximation
  const c0 = [0.267, 0.004, 0.329];
  const c1 = [0.282, 0.140, 0.458];
  const c2 = [0.254, 0.265, 0.530];
  const c3 = [0.207, 0.372, 0.553];
  const c4 = [0.164, 0.471, 0.558];
  const c5 = [0.128, 0.567, 0.551];
  const c6 = [0.135, 0.659, 0.518];
  const c7 = [0.267, 0.749, 0.441];
  const c8 = [0.478, 0.821, 0.318];
  const c9 = [0.741, 0.873, 0.150];
  const c10 = [0.993, 0.906, 0.144];

  const colors = [c0, c1, c2, c3, c4, c5, c6, c7, c8, c9, c10];
  const idx = Math.min(Math.floor(t * 10), 9);
  const frac = (t * 10) - idx;

  const a = colors[idx];
  const b = colors[idx + 1];

  return [
    a[0] + (b[0] - a[0]) * frac,
    a[1] + (b[1] - a[1]) * frac,
    a[2] + (b[2] - a[2]) * frac,
  ];
}

function extractAndProjectGeoJSON(geojson: any): { x: Float32Array; y: Float32Array } {
  const segments: Array<[number, number, number, number]> = [];

  function processRing(ring: [number, number][]) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [lon1, lat1] = ring[i];
      const [lon2, lat2] = ring[i + 1];
      if (Math.abs(lon2 - lon1) > 180) continue;
      if (Math.abs(lat1) > 85 || Math.abs(lat2) > 85) continue;
      segments.push([
        mercatorX(lon1), mercatorY(lat1),
        mercatorX(lon2), mercatorY(lat2)
      ]);
    }
  }

  function processCoordinates(coords: any, type: string) {
    if (type === 'Polygon') {
      for (const ring of coords) processRing(ring);
    } else if (type === 'MultiPolygon') {
      for (const polygon of coords) {
        for (const ring of polygon) processRing(ring);
      }
    }
  }

  if (geojson.type === 'FeatureCollection') {
    for (const feature of geojson.features) {
      if (feature.geometry) {
        processCoordinates(feature.geometry.coordinates, feature.geometry.type);
      }
    }
  }

  const x = new Float32Array(segments.length * 2);
  const y = new Float32Array(segments.length * 2);
  for (let i = 0; i < segments.length; i++) {
    x[i * 2] = segments[i][0];
    x[i * 2 + 1] = segments[i][2];
    y[i * 2] = segments[i][1];
    y[i * 2 + 1] = segments[i][3];
  }

  return { x, y };
}

function projectToScreen(
  dataX: Float32Array,
  dataY: Float32Array,
  view: ViewState,
  width: number,
  height: number
): Float32Array {
  const count = dataX.length;
  const positions = new Float32Array(count * 2);

  const scale = Math.min(width, height) * view.zoom;
  const offsetX = width / 2 - view.centerX * scale;
  const offsetY = height / 2 - view.centerY * scale;

  for (let i = 0; i < count; i++) {
    positions[i * 2] = dataX[i] * scale + offsetX;
    positions[i * 2 + 1] = dataY[i] * scale + offsetY;
  }

  return positions;
}

function projectPointsToScreen(
  points: DataPoint[],
  view: ViewState,
  width: number,
  height: number
): Float32Array {
  const positions = new Float32Array(points.length * 2);

  const scale = Math.min(width, height) * view.zoom;
  const offsetX = width / 2 - view.centerX * scale;
  const offsetY = height / 2 - view.centerY * scale;

  for (let i = 0; i < points.length; i++) {
    positions[i * 2] = points[i].mercX * scale + offsetX;
    positions[i * 2 + 1] = points[i].mercY * scale + offsetY;
  }

  return positions;
}

function buildQuadtree(
  points: DataPoint[],
  view: ViewState,
  width: number,
  height: number
): Quadtree<DataPoint> {
  const scale = Math.min(width, height) * view.zoom;
  const offsetX = width / 2 - view.centerX * scale;
  const offsetY = height / 2 - view.centerY * scale;

  return quadtree<DataPoint>()
    .x(d => d.mercX * scale + offsetX)
    .y(d => d.mercY * scale + offsetY)
    .addAll(points);
}

function render(
  state: GLState,
  view: ViewState,
  width: number,
  height: number,
  pointSize: number = 3
) {
  const { gl, pointProgram, lineProgram, pointBuffers, coastlineBuffer } = state;

  // Light background for print/presentation
  gl.clearColor(0.98, 0.98, 0.98, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const coastlinePositions = projectToScreen(coastlinesX, coastlinesY, view, width, height);
  const pointPositions = projectPointsToScreen(points, view, width, height);

  // Draw coastlines
  gl.useProgram(lineProgram);
  gl.uniform2f(gl.getUniformLocation(lineProgram, 'u_resolution'), width, height);

  gl.bindBuffer(gl.ARRAY_BUFFER, coastlineBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, coastlinePositions, gl.DYNAMIC_DRAW);
  gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), 0.7, 0.7, 0.7, 1.0);
  const aPositionLine = gl.getAttribLocation(lineProgram, 'a_position');
  gl.enableVertexAttribArray(aPositionLine);
  gl.vertexAttribPointer(aPositionLine, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.LINES, 0, coastlinePositions.length / 2);

  // Draw points
  if (points.length > 0) {
    gl.useProgram(pointProgram);
    gl.uniform2f(gl.getUniformLocation(pointProgram, 'u_resolution'), width, height);
    gl.uniform1f(gl.getUniformLocation(pointProgram, 'u_pointSize'), pointSize);

    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.position);
    gl.bufferData(gl.ARRAY_BUFFER, pointPositions, gl.DYNAMIC_DRAW);
    const aPositionPoint = gl.getAttribLocation(pointProgram, 'a_position');
    gl.enableVertexAttribArray(aPositionPoint);
    gl.vertexAttribPointer(aPositionPoint, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.color);
    const aColor = gl.getAttribLocation(pointProgram, 'a_color');
    gl.enableVertexAttribArray(aColor);
    gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.POINTS, 0, points.length);
  }
}

function updateLegend(field: ColorField) {
  const legendLabel = document.getElementById('legendLabel')!;
  const legendGradient = document.getElementById('legendGradient')! as HTMLDivElement;
  const legendMin = document.getElementById('legendMin')!;
  const legendMax = document.getElementById('legendMax')!;

  const labels: Record<ColorField, string> = {
    time: 'Time:',
    heading: 'Heading:',
    pitch: 'Pitch:',
    roll: 'Roll:',
    lat: 'Latitude:',
  };

  legendLabel.textContent = labels[field];

  // Create gradient
  const stops: string[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const [r, g, b] = viridis(t);
    stops.push(`rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`);
  }
  legendGradient.style.background = `linear-gradient(to right, ${stops.join(', ')})`;

  // Update labels
  if (field === 'time') {
    legendMin.textContent = new Date(colorRange.min).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    legendMax.textContent = new Date(colorRange.max).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  } else if (field === 'heading') {
    legendMin.textContent = `${colorRange.min.toFixed(0)}°`;
    legendMax.textContent = `${colorRange.max.toFixed(0)}°`;
  } else if (field === 'lat') {
    legendMin.textContent = `${colorRange.min.toFixed(1)}°`;
    legendMax.textContent = `${colorRange.max.toFixed(1)}°`;
  } else {
    legendMin.textContent = `${colorRange.min.toFixed(1)}°`;
    legendMax.textContent = `${colorRange.max.toFixed(1)}°`;
  }
}

function updateAxisLabels(view: ViewState, width: number, height: number) {
  const scale = Math.min(width, height) * view.zoom;
  const offsetX = width / 2 - view.centerX * scale;
  const offsetY = height / 2 - view.centerY * scale;

  // Calculate visible lon/lat range
  const lonMin = inverseMercatorX((0 - offsetX) / scale);
  const lonMax = inverseMercatorX((width - offsetX) / scale);
  const latMax = inverseMercatorY((0 - offsetY) / scale);
  const latMin = inverseMercatorY((height - offsetY) / scale);

  // Update axis labels
  const xAxis = document.getElementById('xAxis')!;
  const yAxis = document.getElementById('yAxis')!;

  const lonStep = (lonMax - lonMin) / 4;
  const latStep = (latMax - latMin) / 4;

  xAxis.innerHTML = '';
  for (let i = 0; i <= 4; i++) {
    const lon = lonMin + lonStep * i;
    const span = document.createElement('span');
    span.textContent = `${lon.toFixed(0)}°`;
    xAxis.appendChild(span);
  }

  yAxis.innerHTML = '';
  for (let i = 0; i <= 4; i++) {
    const lat = latMax - latStep * i;
    const span = document.createElement('span');
    span.textContent = `${lat.toFixed(0)}°`;
    yAxis.appendChild(span);
  }
}

function exportToPng(state: GLState, view: ViewState, scale: number = 1) {
  const plotWidth = 800 * scale;
  const plotHeight = 500 * scale;

  // Margins for axes and labels
  const margin = {
    top: 50 * scale,
    right: 30 * scale,
    bottom: 70 * scale,
    left: 80 * scale,
  };

  const totalWidth = plotWidth + margin.left + margin.right;
  const totalHeight = plotHeight + margin.top + margin.bottom + 50 * scale; // extra for legend

  // Create 2D canvas for compositing
  const exportCanvas = document.getElementById('exportCanvas') as HTMLCanvasElement;
  exportCanvas.width = totalWidth;
  exportCanvas.height = totalHeight;
  const ctx = exportCanvas.getContext('2d')!;

  // White background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, totalWidth, totalHeight);

  // Title
  ctx.fillStyle = '#1f2937';
  ctx.font = `bold ${18 * scale}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('Geographic Distribution of Data Points', totalWidth / 2, 30 * scale);

  // Create WebGL canvas for the plot
  const glCanvas = document.createElement('canvas');
  glCanvas.width = plotWidth;
  glCanvas.height = plotHeight;

  const exportGL = glCanvas.getContext('webgl', {
    alpha: false,
    antialias: true,
    preserveDrawingBuffer: true,
  })!;

  const exportState: GLState = {
    gl: exportGL,
    pointProgram: createProgram(exportGL, vertexShaderSource, fragmentShaderSource),
    lineProgram: createProgram(exportGL, lineVertexShader, lineFragmentShader),
    pointBuffers: {
      position: exportGL.createBuffer()!,
      color: exportGL.createBuffer()!,
    },
    coastlineBuffer: exportGL.createBuffer()!,
  };

  exportGL.enable(exportGL.BLEND);
  exportGL.blendFunc(exportGL.SRC_ALPHA, exportGL.ONE_MINUS_SRC_ALPHA);
  exportGL.viewport(0, 0, plotWidth, plotHeight);

  exportGL.bindBuffer(exportGL.ARRAY_BUFFER, exportState.pointBuffers.color);
  exportGL.bufferData(exportGL.ARRAY_BUFFER, pointColors, exportGL.STATIC_DRAW);

  render(exportState, view, plotWidth, plotHeight, 4 * scale);

  // Draw plot border and plot
  ctx.strokeStyle = '#e5e7eb';
  ctx.lineWidth = 1 * scale;
  ctx.strokeRect(margin.left, margin.top, plotWidth, plotHeight);
  ctx.drawImage(glCanvas, margin.left, margin.top);

  // Calculate visible range
  const plotScale = Math.min(plotWidth, plotHeight) * view.zoom;
  const offsetX = plotWidth / 2 - view.centerX * plotScale;
  const offsetY = plotHeight / 2 - view.centerY * plotScale;

  const lonMin = inverseMercatorX((0 - offsetX) / plotScale);
  const lonMax = inverseMercatorX((plotWidth - offsetX) / plotScale);
  const latMax = inverseMercatorY((0 - offsetY) / plotScale);
  const latMin = inverseMercatorY((plotHeight - offsetY) / plotScale);

  // Y-axis (latitude)
  ctx.fillStyle = '#6b7280';
  ctx.font = `${11 * scale}px monospace`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (let i = 0; i <= 4; i++) {
    const lat = latMax - (latMax - latMin) * (i / 4);
    const y = margin.top + (i / 4) * plotHeight;
    ctx.fillText(`${lat.toFixed(0)}°`, margin.left - 8 * scale, y);

    // Tick mark
    ctx.strokeStyle = '#d1d5db';
    ctx.beginPath();
    ctx.moveTo(margin.left - 4 * scale, y);
    ctx.lineTo(margin.left, y);
    ctx.stroke();
  }

  // Y-axis label
  ctx.save();
  ctx.translate(20 * scale, margin.top + plotHeight / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = '#374151';
  ctx.font = `${13 * scale}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('Latitude', 0, 0);
  ctx.restore();

  // X-axis (longitude)
  ctx.fillStyle = '#6b7280';
  ctx.font = `${11 * scale}px monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  for (let i = 0; i <= 4; i++) {
    const lon = lonMin + (lonMax - lonMin) * (i / 4);
    const x = margin.left + (i / 4) * plotWidth;
    ctx.fillText(`${lon.toFixed(0)}°`, x, margin.top + plotHeight + 8 * scale);

    // Tick mark
    ctx.strokeStyle = '#d1d5db';
    ctx.beginPath();
    ctx.moveTo(x, margin.top + plotHeight);
    ctx.lineTo(x, margin.top + plotHeight + 4 * scale);
    ctx.stroke();
  }

  // X-axis label
  ctx.fillStyle = '#374151';
  ctx.font = `${13 * scale}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('Longitude', margin.left + plotWidth / 2, margin.top + plotHeight + 35 * scale);

  // Legend
  const legendY = margin.top + plotHeight + 55 * scale;
  const legendWidth = 200 * scale;
  const legendHeight = 12 * scale;
  const legendX = (totalWidth - legendWidth) / 2;

  // Legend label
  const fieldLabels: Record<ColorField, string> = {
    time: 'Time',
    heading: 'Heading',
    pitch: 'Pitch',
    roll: 'Roll',
    lat: 'Latitude',
  };
  ctx.fillStyle = '#374151';
  ctx.font = `${12 * scale}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${fieldLabels[colorField]}:`, legendX - 10 * scale, legendY + legendHeight / 2);

  // Legend gradient
  const gradient = ctx.createLinearGradient(legendX, 0, legendX + legendWidth, 0);
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const [r, g, b] = viridis(t);
    gradient.addColorStop(t, `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(legendX, legendY, legendWidth, legendHeight);
  ctx.strokeStyle = '#d1d5db';
  ctx.strokeRect(legendX, legendY, legendWidth, legendHeight);

  // Legend min/max labels
  ctx.fillStyle = '#6b7280';
  ctx.font = `${10 * scale}px monospace`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  let minLabel: string, maxLabel: string;
  if (colorField === 'time') {
    minLabel = new Date(colorRange.min).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    maxLabel = new Date(colorRange.max).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  } else {
    minLabel = `${colorRange.min.toFixed(1)}°`;
    maxLabel = `${colorRange.max.toFixed(1)}°`;
  }

  ctx.fillText(minLabel, legendX, legendY + legendHeight + 4 * scale);
  ctx.textAlign = 'right';
  ctx.fillText(maxLabel, legendX + legendWidth, legendY + legendHeight + 4 * scale);

  // Point count
  ctx.fillStyle = '#9ca3af';
  ctx.font = `${10 * scale}px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  ctx.textAlign = 'right';
  ctx.fillText(`n = ${points.length.toLocaleString()}`, totalWidth - margin.right, totalHeight - 10 * scale);

  // Download
  const link = document.createElement('a');
  link.download = `scatter-plot-${colorField}-${new Date().toISOString().slice(0, 10)}.png`;
  link.href = exportCanvas.toDataURL('image/png');
  link.click();
}

function formatFieldValue(p: DataPoint, field: ColorField): string {
  switch (field) {
    case 'time': return new Date(p.time).toLocaleString();
    case 'heading': return `${p.heading.toFixed(1)}°`;
    case 'pitch': return `${p.pitch.toFixed(1)}°`;
    case 'roll': return `${p.roll.toFixed(1)}°`;
    case 'lat': return `${p.lat.toFixed(4)}°`;
  }
}

async function main() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const tooltip = document.getElementById('tooltip')!;
  const statsEl = document.getElementById('stats')!;
  const pointCountSelect = document.getElementById('pointCount') as HTMLSelectElement;
  const colorBySelect = document.getElementById('colorBy') as HTMLSelectElement;
  const resetViewBtn = document.getElementById('resetView')!;
  const exportPngBtn = document.getElementById('exportPng')!;
  const exportPngHdBtn = document.getElementById('exportPngHD')!;

  // Canvas size - use devicePixelRatio for sharp rendering
  const dpr = window.devicePixelRatio || 1;
  const CSS_WIDTH = 800;
  const CSS_HEIGHT = 500;
  const WIDTH = CSS_WIDTH * dpr;
  const HEIGHT = CSS_HEIGHT * dpr;

  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  canvas.style.width = `${CSS_WIDTH}px`;
  canvas.style.height = `${CSS_HEIGHT}px`;

  const state = initGL(canvas);
  state.gl.viewport(0, 0, WIDTH, HEIGHT);

  const view: ViewState = {
    centerX: 0.5,
    centerY: 0.5,
    zoom: 1,
  };

  let quadtreeNeedsRebuild = true;

  // Load coastlines
  try {
    const response = await fetch('/output.geojson');
    const geojson = await response.json();
    const coastlines = extractAndProjectGeoJSON(geojson);
    coastlinesX = coastlines.x;
    coastlinesY = coastlines.y;
  } catch (e) {
    console.error('Failed to load GeoJSON:', e);
    coastlinesX = new Float32Array(0);
    coastlinesY = new Float32Array(0);
  }

  async function loadPoints(count: number) {
    statsEl.textContent = 'Loading...';
    points = await loadBinaryData(count);
    updateColors();
    statsEl.textContent = `${points.length.toLocaleString()} points loaded`;
    quadtreeNeedsRebuild = true;
  }

  function updateColors() {
    pointColors = generateColors(points, colorField);
    state.gl.bindBuffer(state.gl.ARRAY_BUFFER, state.pointBuffers.color);
    state.gl.bufferData(state.gl.ARRAY_BUFFER, pointColors, state.gl.STATIC_DRAW);
    updateLegend(colorField);
  }

  await loadPoints(100000);

  // Pan state
  let isPanning = false;
  let lastX = 0, lastY = 0;

  canvas.addEventListener('mousedown', (e) => {
    isPanning = true;
    lastX = e.clientX;
    lastY = e.clientY;
    tooltip.classList.remove('visible');
  });

  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const screenX = (e.clientX - rect.left) * dpr;
    const screenY = (e.clientY - rect.top) * dpr;

    if (isPanning) {
      const dx = (e.clientX - lastX) * dpr;
      const dy = (e.clientY - lastY) * dpr;
      const scale = Math.min(WIDTH, HEIGHT) * view.zoom;

      view.centerX -= dx / scale;
      view.centerY -= dy / scale;

      lastX = e.clientX;
      lastY = e.clientY;
      quadtreeNeedsRebuild = true;
      tooltip.classList.remove('visible');
    } else {
      if (quadtreeNeedsRebuild) {
        pointQuadtree = buildQuadtree(points, view, WIDTH, HEIGHT);
        quadtreeNeedsRebuild = false;
      }

      const nearest = pointQuadtree.find(screenX, screenY, 15 * dpr);

      if (nearest) {
        const scale = Math.min(WIDTH, HEIGHT) * view.zoom;
        const offsetX = WIDTH / 2 - view.centerX * scale;
        const offsetY = HEIGHT / 2 - view.centerY * scale;
        const pointScreenX = nearest.mercX * scale + offsetX;
        const pointScreenY = nearest.mercY * scale + offsetY;

        const dist = Math.hypot(screenX - pointScreenX, screenY - pointScreenY);
        if (dist < 12 * dpr) {
          tooltip.innerHTML =
            `Lat: ${nearest.lat.toFixed(4)}°\n` +
            `Lon: ${nearest.lon.toFixed(4)}°\n` +
            `Time: ${new Date(nearest.time).toLocaleString()}\n` +
            `Heading: ${nearest.heading.toFixed(1)}°\n` +
            `Pitch: ${nearest.pitch.toFixed(1)}°\n` +
            `Roll: ${nearest.roll.toFixed(1)}°`;
          tooltip.style.left = `${e.clientX + 12}px`;
          tooltip.style.top = `${e.clientY + 12}px`;
          tooltip.classList.add('visible');
        } else {
          tooltip.classList.remove('visible');
        }
      } else {
        tooltip.classList.remove('visible');
      }
    }
  });

  canvas.addEventListener('mouseup', () => { isPanning = false; });
  canvas.addEventListener('mouseleave', () => {
    isPanning = false;
    tooltip.classList.remove('visible');
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();

    const rect = canvas.getBoundingClientRect();
    const mouseX = (e.clientX - rect.left) * dpr;
    const mouseY = (e.clientY - rect.top) * dpr;

    const scaleBefore = Math.min(WIDTH, HEIGHT) * view.zoom;
    const dataX = view.centerX + (mouseX - WIDTH / 2) / scaleBefore;
    const dataY = view.centerY + (mouseY - HEIGHT / 2) / scaleBefore;

    const zoomIntensity = 0.002;
    const zoomFactor = Math.exp(-e.deltaY * zoomIntensity);
    const newZoom = Math.max(0.5, Math.min(50, view.zoom * zoomFactor));

    const scaleAfter = Math.min(WIDTH, HEIGHT) * newZoom;
    view.centerX = dataX - (mouseX - WIDTH / 2) / scaleAfter;
    view.centerY = dataY - (mouseY - HEIGHT / 2) / scaleAfter;
    view.zoom = newZoom;

    quadtreeNeedsRebuild = true;
    tooltip.classList.remove('visible');
  });

  canvas.addEventListener('dblclick', () => {
    view.zoom = 1;
    view.centerX = 0.5;
    view.centerY = 0.5;
    quadtreeNeedsRebuild = true;
  });

  resetViewBtn.addEventListener('click', () => {
    view.zoom = 1;
    view.centerX = 0.5;
    view.centerY = 0.5;
    quadtreeNeedsRebuild = true;
  });

  pointCountSelect.addEventListener('change', async () => {
    await loadPoints(parseInt(pointCountSelect.value));
  });

  colorBySelect.addEventListener('change', () => {
    colorField = colorBySelect.value as ColorField;
    updateColors();
  });

  exportPngBtn.addEventListener('click', () => {
    exportToPng(state, view, 1);
  });

  exportPngHdBtn.addEventListener('click', () => {
    exportToPng(state, view, 2);
  });

  function loop() {
    render(state, view, WIDTH, HEIGHT, 4 * dpr);
    updateAxisLabels(view, WIDTH, HEIGHT);
    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

main();
