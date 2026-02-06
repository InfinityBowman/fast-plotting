/**
 * Demo 04: Geographic Projection
 * World map with Mercator projection and geographic data points
 */

import { geoMercator, type GeoProjection } from 'd3-geo';

const vertexShaderSource = `
  attribute vec2 a_position;
  attribute vec4 a_color;

  uniform mat3 u_transform;
  uniform vec2 u_resolution;
  uniform float u_pointSize;
  uniform float u_zoom;

  varying vec4 v_color;

  void main() {
    vec3 transformed = u_transform * vec3(a_position, 1.0);
    vec2 clipSpace = (transformed.xy / u_resolution) * 2.0 - 1.0;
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
  uniform mat3 u_transform;
  uniform vec2 u_resolution;

  void main() {
    vec3 transformed = u_transform * vec3(a_position, 1.0);
    vec2 clipSpace = (transformed.xy / u_resolution) * 2.0 - 1.0;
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
  centerLon: number;
  centerLat: number;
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
  positions: Float32Array;
  geoPositions: Float32Array;
}

// Store raw geographic coordinates for re-projection
let geoCoastlines: [number, number][][] = [];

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
    positions: new Float32Array(0),
    geoPositions: new Float32Array(0),
  };
}

function createProjection(width: number, height: number, view: ViewState): GeoProjection {
  const baseScale = Math.min(width, height) / (2 * Math.PI);
  return geoMercator()
    .center([view.centerLon, view.centerLat])
    .scale(baseScale * view.zoom)
    .translate([width / 2, height / 2]);
}

// Extract line segments from GeoJSON
function extractCoordinatesFromGeoJSON(geojson: any): [number, number][][] {
  const rings: [number, number][][] = [];

  function processCoordinates(coords: any, type: string) {
    if (type === 'Polygon') {
      // coords is array of rings, each ring is array of [lon, lat]
      for (const ring of coords) {
        rings.push(ring as [number, number][]);
      }
    } else if (type === 'MultiPolygon') {
      // coords is array of polygons
      for (const polygon of coords) {
        for (const ring of polygon) {
          rings.push(ring as [number, number][]);
        }
      }
    } else if (type === 'LineString') {
      rings.push(coords as [number, number][]);
    } else if (type === 'MultiLineString') {
      for (const line of coords) {
        rings.push(line as [number, number][]);
      }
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

  return rings;
}

function projectMapData(projection: GeoProjection, coastlineRings: [number, number][][]): { coastlines: Float32Array; graticule: Float32Array } {
  const coastlineVertices: number[] = [];
  const graticuleVertices: number[] = [];

  // Project coastlines
  for (const ring of coastlineRings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const p1 = projection(ring[i]);
      const p2 = projection(ring[i + 1]);
      if (p1 && p2) {
        // Skip very long lines (likely crossing the antimeridian)
        const dx = Math.abs(p2[0] - p1[0]);
        if (dx < 1000) {
          coastlineVertices.push(p1[0], p1[1], p2[0], p2[1]);
        }
      }
    }
  }

  // Generate graticule (grid lines)
  for (let lon = -180; lon <= 180; lon += 30) {
    for (let lat = -80; lat < 80; lat += 5) {
      const p1 = projection([lon, lat]);
      const p2 = projection([lon, lat + 5]);
      if (p1 && p2) {
        graticuleVertices.push(p1[0], p1[1], p2[0], p2[1]);
      }
    }
  }

  for (let lat = -60; lat <= 60; lat += 30) {
    for (let lon = -180; lon < 180; lon += 5) {
      const p1 = projection([lon, lat]);
      const p2 = projection([lon + 5, lat]);
      if (p1 && p2) {
        graticuleVertices.push(p1[0], p1[1], p2[0], p2[1]);
      }
    }
  }

  return {
    coastlines: new Float32Array(coastlineVertices),
    graticule: new Float32Array(graticuleVertices),
  };
}

function generateGeoData(count: number): { lats: Float32Array; lons: Float32Array; colors: Float32Array } {
  const lats = new Float32Array(count);
  const lons = new Float32Array(count);
  const colors = new Float32Array(count * 4);

  const clusters = [
    { lat: 40.7, lon: -74.0, spread: 8, weight: 0.12 },
    { lat: 51.5, lon: -0.1, spread: 5, weight: 0.1 },
    { lat: 35.7, lon: 139.7, spread: 6, weight: 0.1 },
    { lat: 37.8, lon: -122.4, spread: 4, weight: 0.06 },
    { lat: -33.9, lon: 151.2, spread: 5, weight: 0.05 },
    { lat: 55.8, lon: 37.6, spread: 6, weight: 0.06 },
    { lat: 31.2, lon: 121.5, spread: 5, weight: 0.08 },
    { lat: -23.5, lon: -46.6, spread: 6, weight: 0.05 },
    { lat: 28.6, lon: 77.2, spread: 6, weight: 0.06 },
    { lat: 1.3, lon: 103.8, spread: 3, weight: 0.04 },
    { lat: 0, lon: 0, spread: 180, weight: 0.28 },
  ];

  function gaussian(): number {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  for (let i = 0; i < count; i++) {
    let r = Math.random();
    let cluster = clusters[clusters.length - 1];
    for (const c of clusters) {
      if (r < c.weight) {
        cluster = c;
        break;
      }
      r -= c.weight;
    }

    lats[i] = Math.max(-85, Math.min(85, cluster.lat + gaussian() * cluster.spread));
    lons[i] = ((cluster.lon + gaussian() * cluster.spread) % 360 + 540) % 360 - 180;

    const t = (lats[i] + 85) / 170;
    const hue = 0.6 - t * 0.5;
    const [cr, cg, cb] = hslToRgb(hue, 0.8, 0.5);
    colors[i * 4] = cr;
    colors[i * 4 + 1] = cg;
    colors[i * 4 + 2] = cb;
    colors[i * 4 + 3] = 0.8;
  }

  return { lats, lons, colors };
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

function projectPoints(lats: Float32Array, lons: Float32Array, projection: GeoProjection): Float32Array {
  const count = lats.length;
  const positions = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const projected = projection([lons[i], lats[i]]);
    if (projected) {
      positions[i * 2] = projected[0];
      positions[i * 2 + 1] = projected[1];
    }
  }

  return positions;
}

function uploadPointData(state: GLState, positions: Float32Array, colors: Float32Array) {
  const { gl, pointBuffers } = state;

  gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.position);
  gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.color);
  gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);

  state.pointCount = positions.length / 2;
  state.positions = positions;
}

function uploadMapData(state: GLState, coastlines: Float32Array, graticule: Float32Array) {
  const { gl, coastlineBuffer, graticuleBuffer } = state;

  gl.bindBuffer(gl.ARRAY_BUFFER, coastlineBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, coastlines, gl.STATIC_DRAW);
  state.coastlineVertexCount = coastlines.length / 2;

  gl.bindBuffer(gl.ARRAY_BUFFER, graticuleBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, graticule, gl.STATIC_DRAW);
  state.graticuleVertexCount = graticule.length / 2;
}

function render(state: GLState, view: ViewState) {
  const { gl, pointProgram, lineProgram, pointBuffers, coastlineBuffer, graticuleBuffer, coastlineVertexCount, graticuleVertexCount, pointCount } = state;

  gl.clearColor(0.04, 0.08, 0.16, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const width = gl.canvas.width;
  const height = gl.canvas.height;
  const transform = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

  gl.useProgram(lineProgram);
  const uTransform = gl.getUniformLocation(lineProgram, 'u_transform');
  const uResolution = gl.getUniformLocation(lineProgram, 'u_resolution');
  const uColor = gl.getUniformLocation(lineProgram, 'u_color');
  const aPosition = gl.getAttribLocation(lineProgram, 'a_position');

  gl.uniformMatrix3fv(uTransform, false, transform);
  gl.uniform2f(uResolution, width, height);

  // Draw graticule
  if (graticuleVertexCount > 0) {
    gl.uniform4f(uColor, 0.12, 0.2, 0.3, 0.4);
    gl.bindBuffer(gl.ARRAY_BUFFER, graticuleBuffer);
    gl.enableVertexAttribArray(aPosition);
    gl.vertexAttribPointer(aPosition, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.LINES, 0, graticuleVertexCount);
  }

  // Draw coastlines
  if (coastlineVertexCount > 0) {
    gl.uniform4f(uColor, 0.55, 0.8, 0.9, 1.0);
    gl.bindBuffer(gl.ARRAY_BUFFER, coastlineBuffer);
    gl.enableVertexAttribArray(aPosition);
    gl.vertexAttribPointer(aPosition, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.LINES, 0, coastlineVertexCount);
  }

  // Draw points
  if (pointCount > 0) {
    gl.useProgram(pointProgram);
    const uTransformP = gl.getUniformLocation(pointProgram, 'u_transform');
    const uResolutionP = gl.getUniformLocation(pointProgram, 'u_resolution');
    const uPointSize = gl.getUniformLocation(pointProgram, 'u_pointSize');
    const uZoom = gl.getUniformLocation(pointProgram, 'u_zoom');
    const aPositionP = gl.getAttribLocation(pointProgram, 'a_position');
    const aColor = gl.getAttribLocation(pointProgram, 'a_color');

    gl.uniformMatrix3fv(uTransformP, false, transform);
    gl.uniform2f(uResolutionP, width, height);
    gl.uniform1f(uPointSize, 3 * window.devicePixelRatio);
    gl.uniform1f(uZoom, view.zoom);

    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.position);
    gl.enableVertexAttribArray(aPositionP);
    gl.vertexAttribPointer(aPositionP, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.color);
    gl.enableVertexAttribArray(aColor);
    gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.POINTS, 0, pointCount);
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

async function loadGeoJSON(url: string): Promise<any> {
  const response = await fetch(url);
  return response.json();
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

  const view: ViewState = {
    centerLon: 0,
    centerLat: 20,
    zoom: 1,
  };

  let geoData: { lats: Float32Array; lons: Float32Array; colors: Float32Array } | null = null;

  // Load the GeoJSON map data
  console.log('Loading map data...');
  try {
    const geojson = await loadGeoJSON('/output.geojson');
    geoCoastlines = extractCoordinatesFromGeoJSON(geojson);
    console.log(`Loaded ${geoCoastlines.length} boundary rings`);
  } catch (e) {
    console.error('Failed to load GeoJSON:', e);
  }

  function updateProjection() {
    const projection = createProjection(canvas.width, canvas.height, view);

    // Project map
    const { coastlines, graticule } = projectMapData(projection, geoCoastlines);
    uploadMapData(state, coastlines, graticule);

    // Project points
    if (geoData) {
      const positions = projectPoints(geoData.lats, geoData.lons, projection);
      uploadPointData(state, positions, geoData.colors);
    }

    return projection;
  }

  function loadPoints(count: number) {
    geoData = generateGeoData(count);
    state.geoPositions = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      state.geoPositions[i * 2] = geoData.lats[i];
      state.geoPositions[i * 2 + 1] = geoData.lons[i];
    }
    updateProjection();
    pointsEl.textContent = count.toLocaleString();
  }

  resizeCanvas(canvas, state.gl);
  loadPoints(50000);

  let projection = updateProjection();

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
    const x = (e.clientX - rect.left) * dpr;
    const y = (e.clientY - rect.top) * dpr;

    const coords = projection.invert?.([x, y]);
    if (coords) {
      const [lon, lat] = coords;
      mouseCoordsEl.textContent = `Lat: ${lat.toFixed(2)}°, Lon: ${lon.toFixed(2)}°`;
    }

    if (!isPanning) return;

    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;

    const scale = projection.scale();
    const lonDelta = -dx / scale * 60;
    const latDelta = dy / scale * 60;

    view.centerLon = ((view.centerLon + lonDelta) % 360 + 540) % 360 - 180;
    view.centerLat = Math.max(-85, Math.min(85, view.centerLat + latDelta));

    lastX = e.clientX;
    lastY = e.clientY;

    projection = updateProjection();
  });

  canvas.addEventListener('mouseup', () => { isPanning = false; });
  canvas.addEventListener('mouseleave', () => { isPanning = false; });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    // Use deltaY magnitude for smoother, proportional zoom
    const zoomIntensity = 0.002;
    const zoomFactor = Math.exp(-e.deltaY * zoomIntensity);
    view.zoom = Math.max(0.5, Math.min(20, view.zoom * zoomFactor));
    projection = updateProjection();
  });

  canvas.addEventListener('dblclick', () => {
    view.zoom = 1;
    view.centerLon = 0;
    view.centerLat = 20;
    projection = updateProjection();
  });

  resetViewBtn.addEventListener('click', () => {
    view.zoom = 1;
    view.centerLon = 0;
    view.centerLat = 20;
    projection = updateProjection();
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

    const resized = resizeCanvas(canvas, state.gl);
    if (resized) {
      projection = updateProjection();
    }

    render(state, view);

    const avgFrameTime = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
    const fps = 1000 / avgFrameTime;
    fpsEl.textContent = fps.toFixed(1);
    fpsEl.style.color = fps >= 55 ? '#3fb950' : fps >= 30 ? '#d29922' : '#f85149';
    zoomEl.textContent = `${view.zoom.toFixed(1)}x`;
    centerEl.textContent = `${view.centerLat.toFixed(1)}°, ${view.centerLon.toFixed(1)}°`;

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

main();
