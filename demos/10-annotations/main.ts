/**
 * Demo 10: Annotations
 * Based on demo 09's plot interface, with lines, rects, and text annotations
 */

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

interface ViewState {
  centerX: number;
  centerY: number;
  zoom: number;
}

interface DataPoint {
  lat: number;
  lon: number;
  mercX: number;
  mercY: number;
}

interface LineAnnotation {
  type: 'line';
  points: Array<{ lat: number; lon: number }>;
  color: [number, number, number, number];
}

interface RectAnnotation {
  type: 'rect';
  lat1: number; lon1: number;
  lat2: number; lon2: number;
  color: [number, number, number, number];
}

interface TextAnnotation {
  type: 'text';
  lat: number;
  lon: number;
  text: string;
  className?: string;
}

type Annotation = LineAnnotation | RectAnnotation | TextAnnotation;

interface GLState {
  gl: WebGLRenderingContext;
  pointProgram: WebGLProgram;
  lineProgram: WebGLProgram;
  pointBuffers: { position: WebGLBuffer; color: WebGLBuffer };
  lineBuffer: WebGLBuffer;
  coastlineBuffer: WebGLBuffer;
}

// Mercator
function mercatorX(lon: number): number {
  return (lon + 180) / 360;
}

function mercatorY(lat: number): number {
  const latRad = lat * Math.PI / 180;
  return (1 - Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / Math.PI) / 2;
}

function inverseMercatorX(x: number): number {
  return x * 360 - 180;
}

function inverseMercatorY(y: number): number {
  return Math.atan(Math.sinh((1 - 2 * y) * Math.PI)) * 180 / Math.PI;
}

let points: DataPoint[] = [];
let pointColors: Float32Array;
let coastlinesX: Float32Array;
let coastlinesY: Float32Array;
let annotations: Annotation[] = [];
let annotationsVisible = true;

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
  const gl = canvas.getContext('webgl', { alpha: false, antialias: true, preserveDrawingBuffer: true })!;
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  return {
    gl,
    pointProgram: createProgram(gl, vertexShaderSource, fragmentShaderSource),
    lineProgram: createProgram(gl, lineVertexShader, lineFragmentShader),
    pointBuffers: { position: gl.createBuffer()!, color: gl.createBuffer()! },
    lineBuffer: gl.createBuffer()!,
    coastlineBuffer: gl.createBuffer()!,
  };
}

async function loadBinaryData(count: number): Promise<DataPoint[]> {
  const response = await fetch(`/data/points-${count}.bin`);
  const buffer = await response.arrayBuffer();
  const floats = new Float32Array(buffer);
  const pts: DataPoint[] = [];
  for (let i = 0; i < floats.length / 6; i++) {
    const lat = floats[i * 6];
    const lon = floats[i * 6 + 1];
    pts.push({ lat, lon, mercX: mercatorX(lon), mercY: mercatorY(lat) });
  }
  return pts;
}

function generateColors(pts: DataPoint[]): Float32Array {
  const colors = new Float32Array(pts.length * 4);
  for (let i = 0; i < pts.length; i++) {
    const t = (pts[i].lat + 80) / 160;
    const hue = 0.6 - t * 0.5;
    const c = (1 - Math.abs(2 * 0.5 - 1)) * 0.7;
    const x = c * (1 - Math.abs((hue * 6) % 2 - 1));
    const m = 0.5 - c / 2;
    let r = 0, g = 0, b = 0;
    const hh = hue * 6;
    if (hh < 1) { r = c; g = x; }
    else if (hh < 2) { r = x; g = c; }
    else if (hh < 3) { g = c; b = x; }
    else if (hh < 4) { g = x; b = c; }
    else if (hh < 5) { r = x; b = c; }
    else { r = c; b = x; }
    colors[i * 4] = r + m;
    colors[i * 4 + 1] = g + m;
    colors[i * 4 + 2] = b + m;
    colors[i * 4 + 3] = 0.8;
  }
  return colors;
}

function extractGeoJSON(geojson: any): { x: Float32Array; y: Float32Array } {
  const segs: number[][] = [];
  function processRing(ring: [number, number][]) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [lon1, lat1] = ring[i];
      const [lon2, lat2] = ring[i + 1];
      if (Math.abs(lon2 - lon1) > 180 || Math.abs(lat1) > 85 || Math.abs(lat2) > 85) continue;
      segs.push([mercatorX(lon1), mercatorY(lat1), mercatorX(lon2), mercatorY(lat2)]);
    }
  }
  function proc(coords: any, type: string) {
    if (type === 'Polygon') coords.forEach((r: any) => processRing(r));
    else if (type === 'MultiPolygon') coords.forEach((p: any) => p.forEach((r: any) => processRing(r)));
  }
  if (geojson.type === 'FeatureCollection') {
    geojson.features.forEach((f: any) => f.geometry && proc(f.geometry.coordinates, f.geometry.type));
  }
  const x = new Float32Array(segs.length * 2);
  const y = new Float32Array(segs.length * 2);
  segs.forEach((s, i) => { x[i * 2] = s[0]; x[i * 2 + 1] = s[2]; y[i * 2] = s[1]; y[i * 2 + 1] = s[3]; });
  return { x, y };
}

function geoToScreen(lat: number, lon: number, view: ViewState, w: number, h: number): { x: number; y: number } {
  const scale = Math.min(w, h) * view.zoom;
  return {
    x: mercatorX(lon) * scale + w / 2 - view.centerX * scale,
    y: mercatorY(lat) * scale + h / 2 - view.centerY * scale,
  };
}

function projectToScreen(dataX: Float32Array, dataY: Float32Array, view: ViewState, w: number, h: number): Float32Array {
  const out = new Float32Array(dataX.length * 2);
  const scale = Math.min(w, h) * view.zoom;
  const ox = w / 2 - view.centerX * scale;
  const oy = h / 2 - view.centerY * scale;
  for (let i = 0; i < dataX.length; i++) {
    out[i * 2] = dataX[i] * scale + ox;
    out[i * 2 + 1] = dataY[i] * scale + oy;
  }
  return out;
}

function projectPoints(pts: DataPoint[], view: ViewState, w: number, h: number): Float32Array {
  const out = new Float32Array(pts.length * 2);
  const scale = Math.min(w, h) * view.zoom;
  const ox = w / 2 - view.centerX * scale;
  const oy = h / 2 - view.centerY * scale;
  for (let i = 0; i < pts.length; i++) {
    out[i * 2] = pts[i].mercX * scale + ox;
    out[i * 2 + 1] = pts[i].mercY * scale + oy;
  }
  return out;
}

function renderAnnotationLines(state: GLState, view: ViewState, w: number, h: number) {
  const { gl, lineProgram, lineBuffer } = state;
  gl.useProgram(lineProgram);
  gl.uniform2f(gl.getUniformLocation(lineProgram, 'u_resolution'), w, h);
  const aPos = gl.getAttribLocation(lineProgram, 'a_position');
  gl.enableVertexAttribArray(aPos);

  for (const ann of annotations) {
    if (ann.type === 'line') {
      const verts: number[] = [];
      for (let i = 0; i < ann.points.length - 1; i++) {
        const p1 = geoToScreen(ann.points[i].lat, ann.points[i].lon, view, w, h);
        const p2 = geoToScreen(ann.points[i + 1].lat, ann.points[i + 1].lon, view, w, h);
        verts.push(p1.x, p1.y, p2.x, p2.y);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), ...ann.color);
      gl.drawArrays(gl.LINES, 0, verts.length / 2);
    } else if (ann.type === 'rect') {
      const p1 = geoToScreen(ann.lat1, ann.lon1, view, w, h);
      const p2 = geoToScreen(ann.lat2, ann.lon2, view, w, h);
      const verts = new Float32Array([
        p1.x, p1.y, p2.x, p1.y,
        p2.x, p1.y, p2.x, p2.y,
        p2.x, p2.y, p1.x, p2.y,
        p1.x, p2.y, p1.x, p1.y,
      ]);
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), ...ann.color);
      gl.drawArrays(gl.LINES, 0, 8);
    }
  }
}

function updateTextAnnotations(view: ViewState, w: number, h: number, dpr: number, container: HTMLElement) {
  container.innerHTML = '';
  if (!annotationsVisible) return;
  for (const ann of annotations) {
    if (ann.type === 'text') {
      const pos = geoToScreen(ann.lat, ann.lon, view, w, h);
      const cssX = pos.x / dpr;
      const cssY = pos.y / dpr;
      if (cssX < -50 || cssX > w / dpr + 50 || cssY < -50 || cssY > h / dpr + 50) continue;
      const el = document.createElement('div');
      el.className = `annotation-label ${ann.className || ''}`;
      el.textContent = ann.text;
      el.style.left = `${cssX}px`;
      el.style.top = `${cssY}px`;
      container.appendChild(el);
    }
  }
}

function render(state: GLState, view: ViewState, w: number, h: number, pointSize: number) {
  const { gl, pointProgram, lineProgram, pointBuffers, coastlineBuffer } = state;

  gl.clearColor(0.98, 0.98, 0.98, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  // Coastlines
  const coastPos = projectToScreen(coastlinesX, coastlinesY, view, w, h);
  gl.useProgram(lineProgram);
  gl.uniform2f(gl.getUniformLocation(lineProgram, 'u_resolution'), w, h);
  gl.bindBuffer(gl.ARRAY_BUFFER, coastlineBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, coastPos, gl.DYNAMIC_DRAW);
  gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), 0.7, 0.7, 0.7, 1.0);
  const aLine = gl.getAttribLocation(lineProgram, 'a_position');
  gl.enableVertexAttribArray(aLine);
  gl.vertexAttribPointer(aLine, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.LINES, 0, coastPos.length / 2);

  // Annotation lines/rects
  if (annotationsVisible) {
    renderAnnotationLines(state, view, w, h);
  }

  // Points
  if (points.length > 0) {
    const ptPos = projectPoints(points, view, w, h);
    gl.useProgram(pointProgram);
    gl.uniform2f(gl.getUniformLocation(pointProgram, 'u_resolution'), w, h);
    gl.uniform1f(gl.getUniformLocation(pointProgram, 'u_pointSize'), pointSize);

    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.position);
    gl.bufferData(gl.ARRAY_BUFFER, ptPos, gl.DYNAMIC_DRAW);
    const aPos = gl.getAttribLocation(pointProgram, 'a_position');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.color);
    const aCol = gl.getAttribLocation(pointProgram, 'a_color');
    gl.enableVertexAttribArray(aCol);
    gl.vertexAttribPointer(aCol, 4, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.POINTS, 0, points.length);
  }
}

function updateAxisLabels(view: ViewState, w: number, h: number) {
  const scale = Math.min(w, h) * view.zoom;
  const ox = w / 2 - view.centerX * scale;
  const oy = h / 2 - view.centerY * scale;

  const lonMin = inverseMercatorX((0 - ox) / scale);
  const lonMax = inverseMercatorX((w - ox) / scale);
  const latMax = inverseMercatorY((0 - oy) / scale);
  const latMin = inverseMercatorY((h - oy) / scale);

  const xAxis = document.getElementById('xAxis')!;
  const yAxis = document.getElementById('yAxis')!;

  xAxis.innerHTML = '';
  for (let i = 0; i <= 4; i++) {
    const lon = lonMin + (lonMax - lonMin) * (i / 4);
    const span = document.createElement('span');
    span.textContent = `${lon.toFixed(0)}°`;
    xAxis.appendChild(span);
  }

  yAxis.innerHTML = '';
  for (let i = 0; i <= 4; i++) {
    const lat = latMax - (latMax - latMin) * (i / 4);
    const span = document.createElement('span');
    span.textContent = `${lat.toFixed(0)}°`;
    yAxis.appendChild(span);
  }
}

function createSampleAnnotations(): Annotation[] {
  return [
    { type: 'text', lat: 40.7, lon: -74.0, text: 'New York' },
    { type: 'text', lat: 51.5, lon: -0.1, text: 'London' },
    { type: 'text', lat: 35.7, lon: 139.7, text: 'Tokyo' },
    { type: 'text', lat: -33.9, lon: 151.2, text: 'Sydney' },
    { type: 'text', lat: 55, lon: 15, text: 'Europe', className: 'region' },
    { type: 'rect', lat1: 60, lon1: -10, lat2: 35, lon2: 40, color: [0.2, 0.5, 1.0, 0.5] },
    { type: 'line', points: [{ lat: 40.7, lon: -74.0 }, { lat: 51.5, lon: -0.1 }], color: [0.9, 0.2, 0.2, 0.8] },
    { type: 'line', points: [{ lat: 37.8, lon: -122.4 }, { lat: 35.7, lon: 139.7 }], color: [0.2, 0.8, 0.4, 0.8] },
  ];
}

function exportToPng(state: GLState, view: ViewState, dpr: number) {
  const plotWidth = 800 * dpr;
  const plotHeight = 500 * dpr;
  const margin = { top: 50 * dpr, right: 30 * dpr, bottom: 60 * dpr, left: 80 * dpr };
  const totalWidth = plotWidth + margin.left + margin.right;
  const totalHeight = plotHeight + margin.top + margin.bottom;

  const exportCanvas = document.getElementById('exportCanvas') as HTMLCanvasElement;
  exportCanvas.width = totalWidth;
  exportCanvas.height = totalHeight;
  const ctx = exportCanvas.getContext('2d')!;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, totalWidth, totalHeight);

  // Title
  ctx.fillStyle = '#1f2937';
  ctx.font = `bold ${18 * dpr}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('Geographic Data with Annotations', totalWidth / 2, 30 * dpr);

  // Render plot to temp canvas
  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = plotWidth;
  tempCanvas.height = plotHeight;
  const tempGL = tempCanvas.getContext('webgl', { alpha: false, antialias: true, preserveDrawingBuffer: true })!;
  const tempState: GLState = {
    gl: tempGL,
    pointProgram: createProgram(tempGL, vertexShaderSource, fragmentShaderSource),
    lineProgram: createProgram(tempGL, lineVertexShader, lineFragmentShader),
    pointBuffers: { position: tempGL.createBuffer()!, color: tempGL.createBuffer()! },
    lineBuffer: tempGL.createBuffer()!,
    coastlineBuffer: tempGL.createBuffer()!,
  };
  tempGL.enable(tempGL.BLEND);
  tempGL.blendFunc(tempGL.SRC_ALPHA, tempGL.ONE_MINUS_SRC_ALPHA);
  tempGL.viewport(0, 0, plotWidth, plotHeight);
  tempGL.bindBuffer(tempGL.ARRAY_BUFFER, tempState.pointBuffers.color);
  tempGL.bufferData(tempGL.ARRAY_BUFFER, pointColors, tempGL.STATIC_DRAW);

  render(tempState, view, plotWidth, plotHeight, 4 * dpr);
  ctx.drawImage(tempCanvas, margin.left, margin.top);

  // Border
  ctx.strokeStyle = '#e5e7eb';
  ctx.lineWidth = dpr;
  ctx.strokeRect(margin.left, margin.top, plotWidth, plotHeight);

  // Draw text annotations on export
  if (annotationsVisible) {
    ctx.font = `${11 * dpr}px sans-serif`;
    for (const ann of annotations) {
      if (ann.type === 'text') {
        const pos = geoToScreen(ann.lat, ann.lon, view, plotWidth, plotHeight);
        const x = margin.left + pos.x;
        const y = margin.top + pos.y;
        ctx.fillStyle = ann.className === 'region' ? 'rgba(37, 99, 235, 0.9)' : 'rgba(220, 38, 38, 0.9)';
        const tw = ctx.measureText(ann.text).width;
        ctx.fillRect(x - tw / 2 - 4 * dpr, y - 16 * dpr, tw + 8 * dpr, 14 * dpr);
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.fillText(ann.text, x, y - 6 * dpr);
      }
    }
  }

  // Axes
  const scale = Math.min(plotWidth, plotHeight) * view.zoom;
  const ox = plotWidth / 2 - view.centerX * scale;
  const oy = plotHeight / 2 - view.centerY * scale;
  const lonMin = inverseMercatorX(-ox / scale);
  const lonMax = inverseMercatorX((plotWidth - ox) / scale);
  const latMax = inverseMercatorY(-oy / scale);
  const latMin = inverseMercatorY((plotHeight - oy) / scale);

  ctx.fillStyle = '#6b7280';
  ctx.font = `${11 * dpr}px monospace`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const lat = latMax - (latMax - latMin) * (i / 4);
    const y = margin.top + (i / 4) * plotHeight;
    ctx.fillText(`${lat.toFixed(0)}°`, margin.left - 8 * dpr, y);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let i = 0; i <= 4; i++) {
    const lon = lonMin + (lonMax - lonMin) * (i / 4);
    const x = margin.left + (i / 4) * plotWidth;
    ctx.fillText(`${lon.toFixed(0)}°`, x, margin.top + plotHeight + 8 * dpr);
  }

  // Axis labels
  ctx.fillStyle = '#374151';
  ctx.font = `${13 * dpr}px sans-serif`;
  ctx.fillText('Longitude', margin.left + plotWidth / 2, margin.top + plotHeight + 35 * dpr);

  ctx.save();
  ctx.translate(20 * dpr, margin.top + plotHeight / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillText('Latitude', 0, 0);
  ctx.restore();

  // Download
  const link = document.createElement('a');
  link.download = `plot-annotations-${new Date().toISOString().slice(0, 10)}.png`;
  link.href = exportCanvas.toDataURL('image/png');
  link.click();
}

async function main() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const annotationLayer = document.getElementById('annotationLayer')!;
  const statsEl = document.getElementById('stats')!;
  const pointCountSelect = document.getElementById('pointCount') as HTMLSelectElement;
  const resetViewBtn = document.getElementById('resetView')!;
  const toggleBtn = document.getElementById('toggleAnnotations')!;
  const exportBtn = document.getElementById('exportPng')!;

  const dpr = window.devicePixelRatio || 1;
  const CSS_WIDTH = 800, CSS_HEIGHT = 500;
  const WIDTH = CSS_WIDTH * dpr, HEIGHT = CSS_HEIGHT * dpr;
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  canvas.style.width = `${CSS_WIDTH}px`;
  canvas.style.height = `${CSS_HEIGHT}px`;

  const state = initGL(canvas);
  state.gl.viewport(0, 0, WIDTH, HEIGHT);

  const view: ViewState = { centerX: 0.5, centerY: 0.5, zoom: 1 };

  // Load coastlines
  try {
    const resp = await fetch('/output.geojson');
    const geo = await resp.json();
    const c = extractGeoJSON(geo);
    coastlinesX = c.x;
    coastlinesY = c.y;
  } catch {
    coastlinesX = new Float32Array(0);
    coastlinesY = new Float32Array(0);
  }

  annotations = createSampleAnnotations();

  async function loadPoints(count: number) {
    statsEl.textContent = 'Loading...';
    points = await loadBinaryData(count);
    pointColors = generateColors(points);
    state.gl.bindBuffer(state.gl.ARRAY_BUFFER, state.pointBuffers.color);
    state.gl.bufferData(state.gl.ARRAY_BUFFER, pointColors, state.gl.STATIC_DRAW);
    statsEl.textContent = `${points.length.toLocaleString()} points, ${annotations.length} annotations`;
  }

  await loadPoints(100000);

  let isPanning = false, lastX = 0, lastY = 0;

  canvas.addEventListener('mousedown', (e) => { isPanning = true; lastX = e.clientX; lastY = e.clientY; });
  canvas.addEventListener('mousemove', (e) => {
    if (!isPanning) return;
    const dx = (e.clientX - lastX) * dpr;
    const dy = (e.clientY - lastY) * dpr;
    const scale = Math.min(WIDTH, HEIGHT) * view.zoom;
    view.centerX -= dx / scale;
    view.centerY -= dy / scale;
    lastX = e.clientX;
    lastY = e.clientY;
  });
  canvas.addEventListener('mouseup', () => { isPanning = false; });
  canvas.addEventListener('mouseleave', () => { isPanning = false; });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * dpr;
    const my = (e.clientY - rect.top) * dpr;
    const s1 = Math.min(WIDTH, HEIGHT) * view.zoom;
    const dx = view.centerX + (mx - WIDTH / 2) / s1;
    const dy = view.centerY + (my - HEIGHT / 2) / s1;
    const newZoom = Math.max(0.5, Math.min(50, view.zoom * Math.exp(-e.deltaY * 0.002)));
    const s2 = Math.min(WIDTH, HEIGHT) * newZoom;
    view.centerX = dx - (mx - WIDTH / 2) / s2;
    view.centerY = dy - (my - HEIGHT / 2) / s2;
    view.zoom = newZoom;
  });

  canvas.addEventListener('dblclick', () => { view.centerX = 0.5; view.centerY = 0.5; view.zoom = 1; });
  resetViewBtn.addEventListener('click', () => { view.centerX = 0.5; view.centerY = 0.5; view.zoom = 1; });

  toggleBtn.addEventListener('click', () => {
    annotationsVisible = !annotationsVisible;
    toggleBtn.textContent = annotationsVisible ? 'Hide Annotations' : 'Show Annotations';
  });

  pointCountSelect.addEventListener('change', () => loadPoints(parseInt(pointCountSelect.value)));
  exportBtn.addEventListener('click', () => exportToPng(state, view, 2));

  function loop() {
    render(state, view, WIDTH, HEIGHT, 4 * dpr);
    updateAxisLabels(view, WIDTH, HEIGHT);
    updateTextAnnotations(view, WIDTH, HEIGHT, dpr, annotationLayer);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

main();
