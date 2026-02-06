/**
 * Demo 06: Scatter Plot
 * Same as demo 04 but without geographic projection
 * Data in normalized 0-1 space
 */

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
  centerX: number;  // 0-1 normalized
  centerY: number;
  zoom: number;
}

interface GLState {
  gl: WebGLRenderingContext;
  pointProgram: WebGLProgram;
  lineProgram: WebGLProgram;
  pointBuffers: { position: WebGLBuffer; color: WebGLBuffer };
  gridBuffer: WebGLBuffer;
  gridVertexCount: number;
  pointCount: number;
  positions: Float32Array;
}

// Store raw data coordinates (0-1 normalized)
let dataX: Float32Array;
let dataY: Float32Array;
let colors: Float32Array;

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
    gridBuffer: gl.createBuffer()!,
    gridVertexCount: 0,
    pointCount: 0,
    positions: new Float32Array(0),
  };
}

function projectPoints(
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

function projectGrid(view: ViewState, width: number, height: number): Float32Array {
  const vertices: number[] = [];
  const scale = Math.min(width, height) * view.zoom;
  const offsetX = width / 2 - view.centerX * scale;
  const offsetY = height / 2 - view.centerY * scale;

  // Grid lines every 0.1 in data space
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    // Vertical line
    const x = t * scale + offsetX;
    vertices.push(x, offsetY, x, 1 * scale + offsetY);
    // Horizontal line
    const y = t * scale + offsetY;
    vertices.push(offsetX, y, 1 * scale + offsetX, y);
  }

  return new Float32Array(vertices);
}

function generateData(count: number): { x: Float32Array; y: Float32Array; colors: Float32Array } {
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const colors = new Float32Array(count * 4);

  const clusters = [
    { cx: 0.2, cy: 0.2, spread: 0.08 },
    { cx: 0.8, cy: 0.2, spread: 0.06 },
    { cx: 0.5, cy: 0.5, spread: 0.12 },
    { cx: 0.2, cy: 0.8, spread: 0.07 },
    { cx: 0.8, cy: 0.8, spread: 0.09 },
    { cx: 0.35, cy: 0.65, spread: 0.05 },
    { cx: 0.65, cy: 0.35, spread: 0.05 },
  ];

  function gaussian(): number {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  for (let i = 0; i < count; i++) {
    const cluster = clusters[Math.floor(Math.random() * clusters.length)];
    x[i] = Math.max(0, Math.min(1, cluster.cx + gaussian() * cluster.spread));
    y[i] = Math.max(0, Math.min(1, cluster.cy + gaussian() * cluster.spread));

    // Color by position
    const hue = (x[i] + y[i]) * 0.5;
    const [r, g, b] = hslToRgb(hue, 0.7, 0.5);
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

function uploadPointData(state: GLState, positions: Float32Array, colors: Float32Array) {
  const { gl, pointBuffers } = state;

  gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.position);
  gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffers.color);
  gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);

  state.pointCount = positions.length / 2;
  state.positions = positions;
}

function uploadGridData(state: GLState, grid: Float32Array) {
  const { gl, gridBuffer } = state;

  gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, grid, gl.STATIC_DRAW);
  state.gridVertexCount = grid.length / 2;
}

function render(state: GLState, view: ViewState) {
  const { gl, pointProgram, lineProgram, pointBuffers, gridBuffer, gridVertexCount, pointCount } = state;

  gl.clearColor(0.04, 0.08, 0.16, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const width = gl.canvas.width;
  const height = gl.canvas.height;
  const transform = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

  // Draw grid
  if (gridVertexCount > 0) {
    gl.useProgram(lineProgram);
    const uTransform = gl.getUniformLocation(lineProgram, 'u_transform');
    const uResolution = gl.getUniformLocation(lineProgram, 'u_resolution');
    const uColor = gl.getUniformLocation(lineProgram, 'u_color');
    const aPosition = gl.getAttribLocation(lineProgram, 'a_position');

    gl.uniformMatrix3fv(uTransform, false, transform);
    gl.uniform2f(uResolution, width, height);
    gl.uniform4f(uColor, 0.15, 0.25, 0.35, 0.5);

    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
    gl.enableVertexAttribArray(aPosition);
    gl.vertexAttribPointer(aPosition, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.LINES, 0, gridVertexCount);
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

function screenToData(screenX: number, screenY: number, view: ViewState, width: number, height: number): [number, number] {
  const scale = Math.min(width, height) * view.zoom;
  const offsetX = width / 2 - view.centerX * scale;
  const offsetY = height / 2 - view.centerY * scale;

  const dataX = (screenX - offsetX) / scale;
  const dataY = (screenY - offsetY) / scale;

  return [dataX, dataY];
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
    centerX: 0.5,
    centerY: 0.5,
    zoom: 1,
  };

  function updateProjection() {
    const positions = projectPoints(dataX, dataY, view, canvas.width, canvas.height);
    uploadPointData(state, positions, colors);

    const grid = projectGrid(view, canvas.width, canvas.height);
    uploadGridData(state, grid);
  }

  function loadPoints(count: number) {
    const data = generateData(count);
    dataX = data.x;
    dataY = data.y;
    colors = data.colors;
    updateProjection();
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

    const [dataXCoord, dataYCoord] = screenToData(screenX, screenY, view, canvas.width, canvas.height);
    mouseCoordsEl.textContent = `X: ${dataXCoord.toFixed(3)}, Y: ${dataYCoord.toFixed(3)}`;

    if (!isPanning) return;

    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;

    const scale = Math.min(canvas.width, canvas.height) * view.zoom;

    view.centerX -= (dx * dpr) / scale;
    view.centerY -= (dy * dpr) / scale;

    lastX = e.clientX;
    lastY = e.clientY;

    updateProjection();
  });

  canvas.addEventListener('mouseup', () => { isPanning = false; });
  canvas.addEventListener('mouseleave', () => { isPanning = false; });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const zoomIntensity = 0.002;
    const zoomFactor = Math.exp(-e.deltaY * zoomIntensity);
    view.zoom = Math.max(0.5, Math.min(50, view.zoom * zoomFactor));
    updateProjection();
  });

  canvas.addEventListener('dblclick', () => {
    view.zoom = 1;
    view.centerX = 0.5;
    view.centerY = 0.5;
    updateProjection();
  });

  resetViewBtn.addEventListener('click', () => {
    view.zoom = 1;
    view.centerX = 0.5;
    view.centerY = 0.5;
    updateProjection();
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
      updateProjection();
    }

    render(state, view);

    const avgFrameTime = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
    const fps = 1000 / avgFrameTime;
    fpsEl.textContent = fps.toFixed(1);
    fpsEl.style.color = fps >= 55 ? '#3fb950' : fps >= 30 ? '#d29922' : '#f85149';
    zoomEl.textContent = `${view.zoom.toFixed(1)}x`;
    centerEl.textContent = `${view.centerX.toFixed(2)}, ${view.centerY.toFixed(2)}`;

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

main();
