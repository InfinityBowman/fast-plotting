/**
 * Demo 07: Fast Geographic
 * Pre-projects all geo coordinates to Mercator ONCE at load time.
 * Uses GPU-based pan/zoom like demo 06 - no per-frame d3-geo calls.
 */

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

// Mercator projection: lon/lat -> normalized 0-1 coordinates
function mercatorX(lon: number): number {
  return (lon + 180) / 360;
}

function mercatorY(lat: number): number {
  const latRad = lat * Math.PI / 180;
  const y = Math.log(Math.tan(Math.PI / 4 + latRad / 2));
  // Normalize to 0-1, clamping to reasonable bounds (~85 degrees)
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
  centerX: number;  // Mercator normalized 0-1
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
  coastlineVertexCount: number;
  graticuleVertexCount: number;
  pointCount: number;
}

// Pre-projected data in Mercator normalized coordinates
let pointsX: Float32Array;
let pointsY: Float32Array;
let pointColors: Float32Array;
let coastlinesX: Float32Array;  // pairs of x coords for line segments
let coastlinesY: Float32Array;
let graticuleX: Float32Array;
let graticuleY: Float32Array;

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
    coastlineVertexCount: 0,
    graticuleVertexCount: 0,
    pointCount: 0,
  };
}

// Project pre-computed Mercator coords to screen pixels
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

// Extract coordinates from GeoJSON and pre-project to Mercator
function extractAndProjectGeoJSON(geojson: any): { x: Float32Array; y: Float32Array } {
  const segments: Array<[number, number, number, number]> = [];  // x1,y1,x2,y2

  function processRing(ring: [number, number][]) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [lon1, lat1] = ring[i];
      const [lon2, lat2] = ring[i + 1];

      // Skip segments crossing antimeridian
      if (Math.abs(lon2 - lon1) > 180) continue;
      // Skip extreme latitudes (Mercator blows up)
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
    } else if (type === 'LineString') {
      processRing(coords);
    } else if (type === 'MultiLineString') {
      for (const line of coords) processRing(line);
    }
  }

  if (geojson.type === 'FeatureCollection') {
    for (const feature of geojson.features) {
      if (feature.geometry) {
        processCoordinates(feature.geometry.coordinates, feature.geometry.type);
      }
    }
  } else if (geojson.type === 'Feature') {
    processCoordinates(geojson.geometry.coordinates, geojson.geometry.type);
  }

  // Flatten to separate X and Y arrays (for line segments: x1,x2,x1,x2...)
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

// Generate graticule in Mercator coordinates
function generateGraticule(): { x: Float32Array; y: Float32Array } {
  const segments: Array<[number, number, number, number]> = [];

  // Longitude lines
  for (let lon = -180; lon <= 180; lon += 30) {
    for (let lat = -80; lat < 80; lat += 5) {
      segments.push([
        mercatorX(lon), mercatorY(lat),
        mercatorX(lon), mercatorY(lat + 5)
      ]);
    }
  }

  // Latitude lines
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

function generateGeoPoints(count: number): { x: Float32Array; y: Float32Array; colors: Float32Array } {
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const colors = new Float32Array(count * 4);

  const clusters = [
    { lat: 40.7, lon: -74.0, spread: 8 },   // NYC
    { lat: 51.5, lon: -0.1, spread: 5 },    // London
    { lat: 35.7, lon: 139.7, spread: 6 },   // Tokyo
    { lat: 37.8, lon: -122.4, spread: 4 },  // SF
    { lat: -33.9, lon: 151.2, spread: 5 },  // Sydney
    { lat: 55.8, lon: 37.6, spread: 6 },    // Moscow
    { lat: 31.2, lon: 121.5, spread: 5 },   // Shanghai
    { lat: -23.5, lon: -46.6, spread: 6 },  // Sao Paulo
    { lat: 28.6, lon: 77.2, spread: 6 },    // Delhi
    { lat: 1.3, lon: 103.8, spread: 3 },    // Singapore
  ];

  function gaussian(): number {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  for (let i = 0; i < count; i++) {
    const cluster = clusters[Math.floor(Math.random() * clusters.length)];
    const lat = Math.max(-85, Math.min(85, cluster.lat + gaussian() * cluster.spread));
    const lon = ((cluster.lon + gaussian() * cluster.spread) % 360 + 540) % 360 - 180;

    // Pre-project to Mercator
    x[i] = mercatorX(lon);
    y[i] = mercatorY(lat);

    // Color by latitude
    const t = (lat + 85) / 170;
    const hue = 0.6 - t * 0.5;
    const [r, g, b] = hslToRgb(hue, 0.8, 0.5);
    colors[i * 4] = r;
    colors[i * 4 + 1] = g;
    colors[i * 4 + 2] = b;
    colors[i * 4 + 3] = 0.8;
  }

  return { x, y, colors };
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

function uploadLineData(gl: WebGLRenderingContext, buffer: WebGLBuffer, positions: Float32Array): number {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
  return positions.length / 2;
}

function render(state: GLState, view: ViewState, width: number, height: number) {
  const { gl, pointProgram, lineProgram, pointBuffers, coastlineBuffer, graticuleBuffer } = state;

  gl.clearColor(0.04, 0.08, 0.16, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  // Project all data to screen coordinates
  const coastlinePositions = projectToScreen(coastlinesX, coastlinesY, view, width, height);
  const graticulePositions = projectToScreen(graticuleX, graticuleY, view, width, height);
  const pointPositions = projectToScreen(pointsX, pointsY, view, width, height);

  // Upload line data
  gl.bindBuffer(gl.ARRAY_BUFFER, graticuleBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, graticulePositions, gl.DYNAMIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, coastlineBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, coastlinePositions, gl.DYNAMIC_DRAW);

  // Draw graticule
  gl.useProgram(lineProgram);
  gl.uniform2f(gl.getUniformLocation(lineProgram, 'u_resolution'), width, height);
  gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), 0.12, 0.2, 0.3, 0.4);

  const aPositionLine = gl.getAttribLocation(lineProgram, 'a_position');
  gl.bindBuffer(gl.ARRAY_BUFFER, graticuleBuffer);
  gl.enableVertexAttribArray(aPositionLine);
  gl.vertexAttribPointer(aPositionLine, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.LINES, 0, graticulePositions.length / 2);

  // Draw coastlines
  gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), 0.55, 0.8, 0.9, 1.0);
  gl.bindBuffer(gl.ARRAY_BUFFER, coastlineBuffer);
  gl.vertexAttribPointer(aPositionLine, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.LINES, 0, coastlinePositions.length / 2);

  // Draw points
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

  gl.drawArrays(gl.POINTS, 0, pointPositions.length / 2);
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

async function main() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const fpsEl = document.getElementById('fps')!;
  const zoomEl = document.getElementById('zoom')!;
  const centerEl = document.getElementById('center')!;
  const pointsEl = document.getElementById('points')!;
  const mouseCoordsEl = document.getElementById('mouseCoords')!;
  const pointCountSelect = document.getElementById('pointCount') as HTMLSelectElement;
  const regenerateBtn = document.getElementById('regenerate')!;
  const resetViewBtn = document.getElementById('resetView')!;

  const state = initGL(canvas);

  // View centered on 0°,20° in Mercator coords
  const view: ViewState = {
    centerX: mercatorX(0),
    centerY: mercatorY(20),
    zoom: 1,
  };

  // Load and pre-project coastlines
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

  // Generate initial points
  function loadPoints(count: number) {
    const data = generateGeoPoints(count);
    pointsX = data.x;
    pointsY = data.y;
    pointColors = data.colors;

    // Upload colors (only need to do this once per regenerate)
    state.gl.bindBuffer(state.gl.ARRAY_BUFFER, state.pointBuffers.color);
    state.gl.bufferData(state.gl.ARRAY_BUFFER, pointColors, state.gl.STATIC_DRAW);

    pointsEl.textContent = count.toLocaleString();
  }

  resizeCanvas(canvas, state.gl);
  loadPoints(100000);

  // Pan state
  let isPanning = false;
  let lastX = 0, lastY = 0;

  canvas.addEventListener('mousedown', (e) => {
    isPanning = true;
    lastX = e.clientX;
    lastY = e.clientY;
  });

  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const screenX = (e.clientX - rect.left) * dpr;
    const screenY = (e.clientY - rect.top) * dpr;

    // Convert screen to Mercator to lat/lon
    const scale = Math.min(canvas.width, canvas.height) * view.zoom;
    const mercX = view.centerX + (screenX - canvas.width / 2) / scale;
    const mercY = view.centerY + (screenY - canvas.height / 2) / scale;
    const lon = inverseMercatorX(mercX);
    const lat = inverseMercatorY(mercY);
    mouseCoordsEl.textContent = `Lat: ${lat.toFixed(2)}°, Lon: ${lon.toFixed(2)}°`;

    if (!isPanning) return;

    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;

    view.centerX -= (dx * dpr) / scale;
    view.centerY -= (dy * dpr) / scale;

    lastX = e.clientX;
    lastY = e.clientY;
  });

  canvas.addEventListener('mouseup', () => { isPanning = false; });
  canvas.addEventListener('mouseleave', () => { isPanning = false; });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const zoomIntensity = 0.002;
    const zoomFactor = Math.exp(-e.deltaY * zoomIntensity);
    view.zoom = Math.max(0.5, Math.min(50, view.zoom * zoomFactor));
  });

  canvas.addEventListener('dblclick', () => {
    view.zoom = 1;
    view.centerX = mercatorX(0);
    view.centerY = mercatorY(20);
  });

  resetViewBtn.addEventListener('click', () => {
    view.zoom = 1;
    view.centerX = mercatorX(0);
    view.centerY = mercatorY(20);
  });

  pointCountSelect.addEventListener('change', () => {
    loadPoints(parseInt(pointCountSelect.value));
  });

  regenerateBtn.addEventListener('click', () => {
    loadPoints(parseInt(pointCountSelect.value));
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
