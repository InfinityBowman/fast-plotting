/**
 * Demo 08: Tooltip + Real Data
 * Loads binary data with all fields, uses quadtree for hover detection
 */

import { quadtree, type Quadtree } from 'd3-quadtree';

const vertexShaderSource = `
  attribute vec2 a_position;
  attribute vec4 a_color;

  uniform vec2 u_resolution;
  uniform float u_pointSize;
  uniform float u_zoom;

  varying vec4 v_color;

  void main() {
    vec2 clipSpace = (a_position / u_resolution) * 2.0 - 1.0;
    clipSpace.y *= -1.0;
    gl_Position = vec4(clipSpace, 0.0, 1.0);
    gl_PointSize = max(1.0, u_pointSize * sqrt(u_zoom));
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

// Data point with all fields
interface DataPoint {
  index: number;
  lat: number;
  lon: number;
  time: number;
  heading: number;
  pitch: number;
  roll: number;
  // Pre-computed Mercator coordinates
  mercX: number;
  mercY: number;
}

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
  graticuleBuffer: WebGLBuffer;
}

let points: DataPoint[] = [];
let pointColors: Float32Array;
let coastlinesX: Float32Array;
let coastlinesY: Float32Array;
let graticuleX: Float32Array;
let graticuleY: Float32Array;
let pointQuadtree: Quadtree<DataPoint>;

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
  const gl = canvas.getContext('webgl', { alpha: false, antialias: true })!;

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
    graticuleBuffer: gl.createBuffer()!,
  };
}

// Load binary data file
async function loadBinaryData(count: number): Promise<DataPoint[]> {
  const response = await fetch(`/data/points-${count}.bin`);
  const buffer = await response.arrayBuffer();
  const floats = new Float32Array(buffer);

  const points: DataPoint[] = [];
  const pointCount = floats.length / 6;

  for (let i = 0; i < pointCount; i++) {
    const lat = floats[i * 6 + 0];
    const lon = floats[i * 6 + 1];
    const timeSeconds = floats[i * 6 + 2];
    const heading = floats[i * 6 + 3];
    const pitch = floats[i * 6 + 4];
    const roll = floats[i * 6 + 5];

    points.push({
      index: i,
      lat,
      lon,
      time: timeSeconds * 1000, // Convert back to ms
      heading,
      pitch,
      roll,
      mercX: mercatorX(lon),
      mercY: mercatorY(lat),
    });
  }

  return points;
}

// Build quadtree from points (using screen coordinates)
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

// Project Mercator coords to screen pixels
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

// Generate colors based on time field
function generateColors(points: DataPoint[]): Float32Array {
  const colors = new Float32Array(points.length * 4);

  // Find time range
  let minTime = Infinity, maxTime = -Infinity;
  for (const p of points) {
    if (p.time < minTime) minTime = p.time;
    if (p.time > maxTime) maxTime = p.time;
  }
  const timeRange = maxTime - minTime;

  for (let i = 0; i < points.length; i++) {
    const t = (points[i].time - minTime) / timeRange;
    const hue = 0.7 - t * 0.6; // Blue to red over time
    const [r, g, b] = hslToRgb(hue, 0.8, 0.5);
    colors[i * 4] = r;
    colors[i * 4 + 1] = g;
    colors[i * 4 + 2] = b;
    colors[i * 4 + 3] = 0.8;
  }

  return colors;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h * 6) % 2 - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  const hh = h * 6;
  if (hh < 1) { r = c; g = x; }
  else if (hh < 2) { r = x; g = c; }
  else if (hh < 3) { g = c; b = x; }
  else if (hh < 4) { g = x; b = c; }
  else if (hh < 5) { r = x; b = c; }
  else { r = c; b = x; }
  return [r + m, g + m, b + m];
}

// Extract and project GeoJSON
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

function generateGraticule(): { x: Float32Array; y: Float32Array } {
  const segments: Array<[number, number, number, number]> = [];

  for (let lon = -180; lon <= 180; lon += 30) {
    for (let lat = -80; lat < 80; lat += 5) {
      segments.push([
        mercatorX(lon), mercatorY(lat),
        mercatorX(lon), mercatorY(lat + 5)
      ]);
    }
  }

  for (let lat = -60; lat <= 60; lat += 30) {
    for (let lon = -180; lon < 180; lon += 5) {
      segments.push([
        mercatorX(lon), mercatorY(lat),
        mercatorX(lon + 5), mercatorY(lat)
      ]);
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

function render(state: GLState, view: ViewState, width: number, height: number) {
  const { gl, pointProgram, lineProgram, pointBuffers, coastlineBuffer, graticuleBuffer } = state;

  gl.clearColor(0.04, 0.08, 0.16, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const coastlinePositions = projectToScreen(coastlinesX, coastlinesY, view, width, height);
  const graticulePositions = projectToScreen(graticuleX, graticuleY, view, width, height);
  const pointPositions = projectPointsToScreen(points, view, width, height);

  // Draw graticule
  gl.useProgram(lineProgram);
  gl.uniform2f(gl.getUniformLocation(lineProgram, 'u_resolution'), width, height);

  gl.bindBuffer(gl.ARRAY_BUFFER, graticuleBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, graticulePositions, gl.DYNAMIC_DRAW);
  gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), 0.12, 0.2, 0.3, 0.4);
  const aPositionLine = gl.getAttribLocation(lineProgram, 'a_position');
  gl.enableVertexAttribArray(aPositionLine);
  gl.vertexAttribPointer(aPositionLine, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.LINES, 0, graticulePositions.length / 2);

  // Draw coastlines
  gl.bindBuffer(gl.ARRAY_BUFFER, coastlineBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, coastlinePositions, gl.DYNAMIC_DRAW);
  gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), 0.55, 0.8, 0.9, 1.0);
  gl.vertexAttribPointer(aPositionLine, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.LINES, 0, coastlinePositions.length / 2);

  // Draw points
  if (points.length > 0) {
    gl.useProgram(pointProgram);
    gl.uniform2f(gl.getUniformLocation(pointProgram, 'u_resolution'), width, height);
    gl.uniform1f(gl.getUniformLocation(pointProgram, 'u_pointSize'), 3 * window.devicePixelRatio);
    gl.uniform1f(gl.getUniformLocation(pointProgram, 'u_zoom'), view.zoom);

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

function resizeCanvas(canvas: HTMLCanvasElement, gl: WebGLRenderingContext): boolean {
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth * dpr;
  const height = canvas.clientHeight * dpr;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
    return true;
  }
  return false;
}

function formatTime(ms: number): string {
  const date = new Date(ms);
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

async function main() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const fpsEl = document.getElementById('fps')!;
  const zoomEl = document.getElementById('zoom')!;
  const centerEl = document.getElementById('center')!;
  const pointsEl = document.getElementById('points')!;
  const pointCountSelect = document.getElementById('pointCount') as HTMLSelectElement;
  const resetViewBtn = document.getElementById('resetView')!;

  // Tooltip elements
  const tooltip = document.getElementById('tooltip')!;
  const ttLat = document.getElementById('tt-lat')!;
  const ttLon = document.getElementById('tt-lon')!;
  const ttTime = document.getElementById('tt-time')!;
  const ttHeading = document.getElementById('tt-heading')!;
  const ttPitch = document.getElementById('tt-pitch')!;
  const ttRoll = document.getElementById('tt-roll')!;

  const state = initGL(canvas);

  const view: ViewState = {
    centerX: mercatorX(0),
    centerY: mercatorY(20),
    zoom: 1,
  };

  let quadtreeNeedsRebuild = true;

  // Load coastlines
  console.log('Loading map data...');
  try {
    const response = await fetch('/output.geojson');
    const geojson = await response.json();
    const coastlines = extractAndProjectGeoJSON(geojson);
    coastlinesX = coastlines.x;
    coastlinesY = coastlines.y;
    console.log(`Loaded ${coastlinesX.length / 2} coastline segments`);
  } catch (e) {
    console.error('Failed to load GeoJSON:', e);
    coastlinesX = new Float32Array(0);
    coastlinesY = new Float32Array(0);
  }

  // Generate graticule
  const graticule = generateGraticule();
  graticuleX = graticule.x;
  graticuleY = graticule.y;

  // Load points
  async function loadPoints(count: number) {
    console.log(`Loading ${count} points...`);
    points = await loadBinaryData(count);
    pointColors = generateColors(points);

    // Upload colors
    state.gl.bindBuffer(state.gl.ARRAY_BUFFER, state.pointBuffers.color);
    state.gl.bufferData(state.gl.ARRAY_BUFFER, pointColors, state.gl.STATIC_DRAW);

    pointsEl.textContent = count.toLocaleString();
    quadtreeNeedsRebuild = true;
    console.log(`Loaded ${points.length} points`);
  }

  resizeCanvas(canvas, state.gl);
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
    const dpr = window.devicePixelRatio || 1;
    const screenX = (e.clientX - rect.left) * dpr;
    const screenY = (e.clientY - rect.top) * dpr;

    if (isPanning) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      const scale = Math.min(canvas.width, canvas.height) * view.zoom;

      view.centerX -= (dx * dpr) / scale;
      view.centerY -= (dy * dpr) / scale;

      lastX = e.clientX;
      lastY = e.clientY;
      quadtreeNeedsRebuild = true;
      tooltip.classList.remove('visible');
    } else {
      // Hover: find nearest point
      if (quadtreeNeedsRebuild) {
        pointQuadtree = buildQuadtree(points, view, canvas.width, canvas.height);
        quadtreeNeedsRebuild = false;
      }

      const nearest = pointQuadtree.find(screenX, screenY, 20 * dpr);

      if (nearest) {
        // Calculate screen position of the point
        const scale = Math.min(canvas.width, canvas.height) * view.zoom;
        const offsetX = canvas.width / 2 - view.centerX * scale;
        const offsetY = canvas.height / 2 - view.centerY * scale;
        const pointScreenX = nearest.mercX * scale + offsetX;
        const pointScreenY = nearest.mercY * scale + offsetY;

        // Check if actually close enough
        const dist = Math.hypot(screenX - pointScreenX, screenY - pointScreenY);
        if (dist < 15 * dpr) {
          // Show tooltip
          ttLat.textContent = `${nearest.lat.toFixed(4)}°`;
          ttLon.textContent = `${nearest.lon.toFixed(4)}°`;
          ttTime.textContent = formatTime(nearest.time);
          ttHeading.textContent = `${nearest.heading.toFixed(1)}°`;
          ttPitch.textContent = `${nearest.pitch.toFixed(1)}°`;
          ttRoll.textContent = `${nearest.roll.toFixed(1)}°`;

          // Position tooltip
          const tooltipX = e.clientX + 15;
          const tooltipY = e.clientY + 15;
          tooltip.style.left = `${tooltipX}px`;
          tooltip.style.top = `${tooltipY}px`;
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
    const dpr = window.devicePixelRatio || 1;
    const mouseX = (e.clientX - rect.left) * dpr;
    const mouseY = (e.clientY - rect.top) * dpr;

    // Convert mouse position to data (Mercator) coordinates before zoom
    const scaleBefore = Math.min(canvas.width, canvas.height) * view.zoom;
    const dataX = view.centerX + (mouseX - canvas.width / 2) / scaleBefore;
    const dataY = view.centerY + (mouseY - canvas.height / 2) / scaleBefore;

    // Apply zoom
    const zoomIntensity = 0.002;
    const zoomFactor = Math.exp(-e.deltaY * zoomIntensity);
    const newZoom = Math.max(0.5, Math.min(50, view.zoom * zoomFactor));

    // Adjust center so mouse position stays over the same data point
    const scaleAfter = Math.min(canvas.width, canvas.height) * newZoom;
    view.centerX = dataX - (mouseX - canvas.width / 2) / scaleAfter;
    view.centerY = dataY - (mouseY - canvas.height / 2) / scaleAfter;
    view.zoom = newZoom;

    quadtreeNeedsRebuild = true;
    tooltip.classList.remove('visible');
  });

  canvas.addEventListener('dblclick', () => {
    view.zoom = 1;
    view.centerX = mercatorX(0);
    view.centerY = mercatorY(20);
    quadtreeNeedsRebuild = true;
  });

  resetViewBtn.addEventListener('click', () => {
    view.zoom = 1;
    view.centerX = mercatorX(0);
    view.centerY = mercatorY(20);
    quadtreeNeedsRebuild = true;
  });

  pointCountSelect.addEventListener('change', async () => {
    await loadPoints(parseInt(pointCountSelect.value));
  });

  // FPS tracking
  const frameTimes: number[] = [];
  let lastTime = performance.now();

  function loop() {
    const now = performance.now();
    frameTimes.push(now - lastTime);
    lastTime = now;
    if (frameTimes.length > 60) frameTimes.shift();

    resizeCanvas(canvas, state.gl);
    render(state, view, canvas.width, canvas.height);

    const avgFrameTime = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
    const fps = 1000 / avgFrameTime;
    fpsEl.textContent = fps.toFixed(1);
    fpsEl.style.color = fps >= 55 ? '#3fb950' : fps >= 30 ? '#d29922' : '#f85149';
    zoomEl.textContent = `${view.zoom.toFixed(1)}x`;

    const centerLon = inverseMercatorX(view.centerX);
    const centerLat = inverseMercatorY(view.centerY);
    centerEl.textContent = `${centerLat.toFixed(1)}°, ${centerLon.toFixed(1)}°`;

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

main();
