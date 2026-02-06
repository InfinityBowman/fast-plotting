/**
 * Demo 05: Data Filtering
 * Filter 100k+ points by data fields with real-time updates
 */

import { scaleSequential, scaleLinear } from 'd3-scale';
import { interpolateViridis, interpolateTurbo, interpolateRdBu, interpolatePiYG } from 'd3-scale-chromatic';
import { geoMercator, type GeoProjection } from 'd3-geo';

const vertexShaderSource = `
  attribute vec2 a_position;
  attribute vec4 a_color;
  attribute float a_visible;

  uniform vec2 u_resolution;
  uniform float u_pointSize;

  varying vec4 v_color;
  varying float v_visible;

  void main() {
    // Filter: move invisible points off-screen
    if (a_visible < 0.5) {
      gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
      gl_PointSize = 0.0;
      v_visible = 0.0;
      return;
    }

    vec2 clipSpace = (a_position / u_resolution) * 2.0 - 1.0;
    clipSpace.y *= -1.0;

    gl_Position = vec4(clipSpace, 0.0, 1.0);
    gl_PointSize = u_pointSize;
    v_color = a_color;
    v_visible = 1.0;
  }
`;

const fragmentShaderSource = `
  precision mediump float;
  varying vec4 v_color;
  varying float v_visible;

  void main() {
    if (v_visible < 0.5) discard;

    vec2 coord = gl_PointCoord - vec2(0.5);
    float dist = length(coord);
    float alpha = 1.0 - smoothstep(0.4, 0.5, dist);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(v_color.rgb, v_color.a * alpha);
  }
`;

interface DataPoint {
  lat: number;
  lon: number;
  time: number;       // Unix timestamp (seconds)
  heading: number;    // 0-360
  pitch: number;      // -90 to 90
  roll: number;       // -180 to 180
}

interface Filters {
  timeMin: number;
  timeMax: number;
  headingMin: number;
  headingMax: number;
  pitchMin: number;
  pitchMax: number;
  rollMin: number;
  rollMax: number;
}

interface Dataset {
  positions: Float32Array;  // Projected screen coords
  lats: Float32Array;
  lons: Float32Array;
  times: Float32Array;
  headings: Float32Array;
  pitches: Float32Array;
  rolls: Float32Array;
  colors: Float32Array;
  visible: Float32Array;
  count: number;
  timeExtent: [number, number];
}

interface GLState {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  buffers: {
    position: WebGLBuffer;
    color: WebGLBuffer;
    visible: WebGLBuffer;
  };
}

function createShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader)!);
  }
  return shader;
}

function createProgram(gl: WebGLRenderingContext): WebGLProgram {
  const program = gl.createProgram()!;
  gl.attachShader(program, createShader(gl, gl.VERTEX_SHADER, vertexShaderSource));
  gl.attachShader(program, createShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program)!);
  }
  return program;
}

function initGL(canvas: HTMLCanvasElement): GLState {
  const gl = canvas.getContext('webgl', { alpha: false })!;
  const program = createProgram(gl);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  return {
    gl,
    program,
    buffers: {
      position: gl.createBuffer()!,
      color: gl.createBuffer()!,
      visible: gl.createBuffer()!,
    },
  };
}

function generateData(count: number): Omit<Dataset, 'positions' | 'colors' | 'visible'> {
  const lats = new Float32Array(count);
  const lons = new Float32Array(count);
  const times = new Float32Array(count);
  const headings = new Float32Array(count);
  const pitches = new Float32Array(count);
  const rolls = new Float32Array(count);

  const clusters = [
    { lat: 40.7, lon: -74.0, spread: 8 },
    { lat: 51.5, lon: -0.1, spread: 5 },
    { lat: 35.7, lon: 139.7, spread: 6 },
    { lat: 37.8, lon: -122.4, spread: 4 },
    { lat: -33.9, lon: 151.2, spread: 5 },
    { lat: 28.6, lon: 77.2, spread: 6 },
  ];

  const baseTime = Date.UTC(2024, 0, 1) / 1000;
  const yearSeconds = 365 * 24 * 60 * 60;

  function gaussian(): number {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  for (let i = 0; i < count; i++) {
    const cluster = clusters[Math.floor(Math.random() * clusters.length)];
    lats[i] = Math.max(-85, Math.min(85, cluster.lat + gaussian() * cluster.spread));
    lons[i] = ((cluster.lon + gaussian() * cluster.spread) % 360 + 540) % 360 - 180;
    times[i] = baseTime + Math.random() * yearSeconds;
    headings[i] = Math.random() * 360;
    pitches[i] = gaussian() * 20;
    rolls[i] = gaussian() * 30;
  }

  let minTime = Infinity, maxTime = -Infinity;
  for (let i = 0; i < count; i++) {
    if (times[i] < minTime) minTime = times[i];
    if (times[i] > maxTime) maxTime = times[i];
  }

  return {
    lats, lons, times, headings, pitches, rolls,
    count,
    timeExtent: [minTime, maxTime],
  };
}

function projectData(data: Omit<Dataset, 'positions' | 'colors' | 'visible'>, projection: GeoProjection): Float32Array {
  const positions = new Float32Array(data.count * 2);

  for (let i = 0; i < data.count; i++) {
    const p = projection([data.lons[i], data.lats[i]]);
    if (p) {
      positions[i * 2] = p[0];
      positions[i * 2 + 1] = p[1];
    }
  }

  return positions;
}

function computeColors(
  data: Dataset,
  colorBy: 'time' | 'heading' | 'pitch' | 'roll' | 'lat'
): Float32Array {
  const colors = new Float32Array(data.count * 4);

  let scale: (t: number) => string;
  let getValue: (i: number) => number;
  let domain: [number, number];

  switch (colorBy) {
    case 'time':
      domain = data.timeExtent;
      scale = scaleSequential(interpolateViridis).domain(domain);
      getValue = (i) => data.times[i];
      break;
    case 'heading':
      domain = [0, 360];
      scale = scaleSequential(interpolateTurbo).domain(domain);
      getValue = (i) => data.headings[i];
      break;
    case 'pitch':
      domain = [-90, 90];
      scale = scaleSequential(interpolateRdBu).domain(domain);
      getValue = (i) => data.pitches[i];
      break;
    case 'roll':
      domain = [-180, 180];
      scale = scaleSequential(interpolatePiYG).domain(domain);
      getValue = (i) => data.rolls[i];
      break;
    case 'lat':
      domain = [-85, 85];
      scale = scaleSequential(interpolateViridis).domain(domain);
      getValue = (i) => data.lats[i];
      break;
  }

  for (let i = 0; i < data.count; i++) {
    const colorStr = scale(getValue(i));
    const match = colorStr.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    if (match) {
      colors[i * 4] = parseInt(match[1]) / 255;
      colors[i * 4 + 1] = parseInt(match[2]) / 255;
      colors[i * 4 + 2] = parseInt(match[3]) / 255;
      colors[i * 4 + 3] = 0.8;
    } else {
      colors[i * 4] = 0.5;
      colors[i * 4 + 1] = 0.5;
      colors[i * 4 + 2] = 0.5;
      colors[i * 4 + 3] = 0.8;
    }
  }

  return colors;
}

function applyFilters(data: Dataset, filters: Filters): { visible: Float32Array; visibleCount: number; filterTime: number } {
  const start = performance.now();
  const visible = new Float32Array(data.count);
  let visibleCount = 0;

  const { timeMin, timeMax } = filters;
  const timeRange = data.timeExtent[1] - data.timeExtent[0];
  const actualTimeMin = data.timeExtent[0] + (timeMin / 100) * timeRange;
  const actualTimeMax = data.timeExtent[0] + (timeMax / 100) * timeRange;

  for (let i = 0; i < data.count; i++) {
    const t = data.times[i];
    const h = data.headings[i];
    const p = data.pitches[i];
    const r = data.rolls[i];

    const pass =
      t >= actualTimeMin && t <= actualTimeMax &&
      h >= filters.headingMin && h <= filters.headingMax &&
      p >= filters.pitchMin && p <= filters.pitchMax &&
      r >= filters.rollMin && r <= filters.rollMax;

    visible[i] = pass ? 1 : 0;
    if (pass) visibleCount++;
  }

  const filterTime = performance.now() - start;
  return { visible, visibleCount, filterTime };
}

function uploadBuffers(state: GLState, data: Dataset) {
  const { gl, buffers } = state;

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.position);
  gl.bufferData(gl.ARRAY_BUFFER, data.positions, gl.STATIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.color);
  gl.bufferData(gl.ARRAY_BUFFER, data.colors, gl.DYNAMIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.visible);
  gl.bufferData(gl.ARRAY_BUFFER, data.visible, gl.DYNAMIC_DRAW);
}

function updateVisibleBuffer(state: GLState, visible: Float32Array) {
  const { gl, buffers } = state;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.visible);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, visible);
}

function updateColorBuffer(state: GLState, colors: Float32Array) {
  const { gl, buffers } = state;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.color);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, colors);
}

function render(state: GLState, count: number) {
  const { gl, program, buffers } = state;

  gl.clearColor(0.04, 0.08, 0.16, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  gl.useProgram(program);

  const uResolution = gl.getUniformLocation(program, 'u_resolution');
  const uPointSize = gl.getUniformLocation(program, 'u_pointSize');
  gl.uniform2f(uResolution, gl.canvas.width, gl.canvas.height);
  gl.uniform1f(uPointSize, 4 * window.devicePixelRatio);

  const aPosition = gl.getAttribLocation(program, 'a_position');
  const aColor = gl.getAttribLocation(program, 'a_color');
  const aVisible = gl.getAttribLocation(program, 'a_visible');

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.position);
  gl.enableVertexAttribArray(aPosition);
  gl.vertexAttribPointer(aPosition, 2, gl.FLOAT, false, 0, 0);

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.color);
  gl.enableVertexAttribArray(aColor);
  gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, 0, 0);

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.visible);
  gl.enableVertexAttribArray(aVisible);
  gl.vertexAttribPointer(aVisible, 1, gl.FLOAT, false, 0, 0);

  gl.drawArrays(gl.POINTS, 0, count);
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

function formatDate(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function main() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const fpsEl = document.getElementById('fps')!;
  const totalPointsEl = document.getElementById('totalPoints')!;
  const visiblePointsEl = document.getElementById('visiblePoints')!;
  const filterTimeEl = document.getElementById('filterTime')!;
  const colorBySelect = document.getElementById('colorBy') as HTMLSelectElement;
  const resetFiltersBtn = document.getElementById('resetFilters')!;

  // Filter elements
  const timeMinInput = document.getElementById('timeMin') as HTMLInputElement;
  const timeMaxInput = document.getElementById('timeMax') as HTMLInputElement;
  const headingMinInput = document.getElementById('headingMin') as HTMLInputElement;
  const headingMaxInput = document.getElementById('headingMax') as HTMLInputElement;
  const pitchMinInput = document.getElementById('pitchMin') as HTMLInputElement;
  const pitchMaxInput = document.getElementById('pitchMax') as HTMLInputElement;
  const rollMinInput = document.getElementById('rollMin') as HTMLInputElement;
  const rollMaxInput = document.getElementById('rollMax') as HTMLInputElement;

  const timeMinVal = document.getElementById('timeMinVal')!;
  const timeMaxVal = document.getElementById('timeMaxVal')!;
  const headingMinVal = document.getElementById('headingMinVal')!;
  const headingMaxVal = document.getElementById('headingMaxVal')!;
  const pitchMinVal = document.getElementById('pitchMinVal')!;
  const pitchMaxVal = document.getElementById('pitchMaxVal')!;
  const rollMinVal = document.getElementById('rollMinVal')!;
  const rollMaxVal = document.getElementById('rollMaxVal')!;

  const state = initGL(canvas);
  resizeCanvas(canvas, state.gl);

  // Generate data
  const POINT_COUNT = 100000;
  const rawData = generateData(POINT_COUNT);

  // Create projection
  const projection = geoMercator()
    .center([0, 20])
    .scale(Math.min(canvas.width, canvas.height) / (2 * Math.PI))
    .translate([canvas.width / 2, canvas.height / 2]);

  // Build full dataset
  const dataset: Dataset = {
    ...rawData,
    positions: projectData(rawData, projection),
    colors: new Float32Array(POINT_COUNT * 4),
    visible: new Float32Array(POINT_COUNT).fill(1),
  };

  // Initial color computation
  dataset.colors = computeColors(dataset, 'time');

  uploadBuffers(state, dataset);
  totalPointsEl.textContent = POINT_COUNT.toLocaleString();

  // Filters state
  const filters: Filters = {
    timeMin: 0,
    timeMax: 100,
    headingMin: 0,
    headingMax: 360,
    pitchMin: -90,
    pitchMax: 90,
    rollMin: -180,
    rollMax: 180,
  };

  let filterDebounce: number | null = null;

  function updateFilters() {
    if (filterDebounce) clearTimeout(filterDebounce);
    filterDebounce = window.setTimeout(() => {
      const result = applyFilters(dataset, filters);
      dataset.visible = result.visible;
      updateVisibleBuffer(state, result.visible);
      visiblePointsEl.textContent = result.visibleCount.toLocaleString();
      filterTimeEl.textContent = `${result.filterTime.toFixed(1)}ms`;
    }, 16);
  }

  function updateFilterDisplay() {
    const timeRange = dataset.timeExtent[1] - dataset.timeExtent[0];
    timeMinVal.textContent = formatDate(dataset.timeExtent[0] + (filters.timeMin / 100) * timeRange);
    timeMaxVal.textContent = formatDate(dataset.timeExtent[0] + (filters.timeMax / 100) * timeRange);
    headingMinVal.textContent = `${filters.headingMin}°`;
    headingMaxVal.textContent = `${filters.headingMax}°`;
    pitchMinVal.textContent = `${filters.pitchMin}°`;
    pitchMaxVal.textContent = `${filters.pitchMax}°`;
    rollMinVal.textContent = `${filters.rollMin}°`;
    rollMaxVal.textContent = `${filters.rollMax}°`;
  }

  // Wire up filter inputs
  timeMinInput.addEventListener('input', () => {
    filters.timeMin = parseFloat(timeMinInput.value);
    if (filters.timeMin > filters.timeMax) {
      filters.timeMax = filters.timeMin;
      timeMaxInput.value = String(filters.timeMax);
    }
    updateFilterDisplay();
    updateFilters();
  });

  timeMaxInput.addEventListener('input', () => {
    filters.timeMax = parseFloat(timeMaxInput.value);
    if (filters.timeMax < filters.timeMin) {
      filters.timeMin = filters.timeMax;
      timeMinInput.value = String(filters.timeMin);
    }
    updateFilterDisplay();
    updateFilters();
  });

  headingMinInput.addEventListener('input', () => {
    filters.headingMin = parseFloat(headingMinInput.value);
    updateFilterDisplay();
    updateFilters();
  });

  headingMaxInput.addEventListener('input', () => {
    filters.headingMax = parseFloat(headingMaxInput.value);
    updateFilterDisplay();
    updateFilters();
  });

  pitchMinInput.addEventListener('input', () => {
    filters.pitchMin = parseFloat(pitchMinInput.value);
    updateFilterDisplay();
    updateFilters();
  });

  pitchMaxInput.addEventListener('input', () => {
    filters.pitchMax = parseFloat(pitchMaxInput.value);
    updateFilterDisplay();
    updateFilters();
  });

  rollMinInput.addEventListener('input', () => {
    filters.rollMin = parseFloat(rollMinInput.value);
    updateFilterDisplay();
    updateFilters();
  });

  rollMaxInput.addEventListener('input', () => {
    filters.rollMax = parseFloat(rollMaxInput.value);
    updateFilterDisplay();
    updateFilters();
  });

  resetFiltersBtn.addEventListener('click', () => {
    filters.timeMin = 0;
    filters.timeMax = 100;
    filters.headingMin = 0;
    filters.headingMax = 360;
    filters.pitchMin = -90;
    filters.pitchMax = 90;
    filters.rollMin = -180;
    filters.rollMax = 180;

    timeMinInput.value = '0';
    timeMaxInput.value = '100';
    headingMinInput.value = '0';
    headingMaxInput.value = '360';
    pitchMinInput.value = '-90';
    pitchMaxInput.value = '90';
    rollMinInput.value = '-180';
    rollMaxInput.value = '180';

    updateFilterDisplay();
    updateFilters();
  });

  colorBySelect.addEventListener('change', () => {
    const colorBy = colorBySelect.value as 'time' | 'heading' | 'pitch' | 'roll' | 'lat';
    dataset.colors = computeColors(dataset, colorBy);
    updateColorBuffer(state, dataset.colors);
  });

  // Initial filter application
  updateFilterDisplay();
  updateFilters();

  // FPS tracking
  const frameTimes: number[] = [];
  let lastTime = performance.now();

  function loop() {
    const now = performance.now();
    frameTimes.push(now - lastTime);
    lastTime = now;
    if (frameTimes.length > 60) frameTimes.shift();

    resizeCanvas(canvas, state.gl);
    render(state, dataset.count);

    const fps = 1000 / (frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length);
    fpsEl.textContent = fps.toFixed(0);
    fpsEl.style.color = fps >= 55 ? '#3fb950' : fps >= 30 ? '#d29922' : '#f85149';

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

main();
