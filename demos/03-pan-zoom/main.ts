/**
 * Demo 03: Pan & Zoom
 * Scatter plot with pan/zoom - same structure as demo 04 but without geographic projection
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

interface ViewState {
  centerX: number;
  centerY: number;
  zoom: number;
}

interface GLState {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  buffers: { position: WebGLBuffer; color: WebGLBuffer };
  pointCount: number;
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
  const gl = canvas.getContext('webgl', { alpha: false, antialias: true })!;

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  return {
    gl,
    program: createProgram(gl),
    buffers: {
      position: gl.createBuffer()!,
      color: gl.createBuffer()!,
    },
    pointCount: 0,
  };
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

function uploadData(state: GLState, positions: Float32Array, colors: Float32Array) {
  const { gl, buffers } = state;

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.position);
  gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.color);
  gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);

  state.pointCount = positions.length / 2;
}

function render(state: GLState, view: ViewState) {
  const { gl, program, buffers, pointCount } = state;

  gl.clearColor(0.04, 0.08, 0.16, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  if (pointCount === 0) return;

  const width = gl.canvas.width;
  const height = gl.canvas.height;

  gl.useProgram(program);

  gl.uniform2f(gl.getUniformLocation(program, 'u_resolution'), width, height);
  gl.uniform1f(gl.getUniformLocation(program, 'u_pointSize'), Math.max(2, 3 * Math.sqrt(view.zoom) * window.devicePixelRatio));

  const aPosition = gl.getAttribLocation(program, 'a_position');
  const aColor = gl.getAttribLocation(program, 'a_color');

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.position);
  gl.enableVertexAttribArray(aPosition);
  gl.vertexAttribPointer(aPosition, 2, gl.FLOAT, false, 0, 0);

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.color);
  gl.enableVertexAttribArray(aColor);
  gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, 0, 0);

  gl.drawArrays(gl.POINTS, 0, pointCount);
}

function resizeCanvas(canvas: HTMLCanvasElement, gl: WebGLRenderingContext): boolean {
  const dpr = window.devicePixelRatio || 1;
  const width = Math.floor(canvas.clientWidth * dpr);
  const height = Math.floor(canvas.clientHeight * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
    return true;
  }
  return false;
}

function main() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const fpsEl = document.getElementById('fps')!;
  const zoomEl = document.getElementById('zoom')!;
  const panXEl = document.getElementById('panX')!;
  const panYEl = document.getElementById('panY')!;
  const pointsEl = document.getElementById('points')!;
  const resetBtn = document.getElementById('resetView')!;

  const state = initGL(canvas);

  const view: ViewState = {
    centerX: 0.5,
    centerY: 0.5,
    zoom: 1,
  };

  let initialized = false;

  function updateProjection() {
    // Skip if canvas has no size yet
    if (canvas.width === 0 || canvas.height === 0) return;
    const positions = projectPoints(dataX, dataY, view, canvas.width, canvas.height);
    uploadData(state, positions, colors);
  }

  function loadPoints(count: number) {
    const data = generateData(count);
    dataX = data.x;
    dataY = data.y;
    colors = data.colors;
    pointsEl.textContent = count.toLocaleString();
    console.log('Generated', count, 'points, sample:', dataX[0], dataY[0]);
  }

  // Generate data immediately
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
    if (!isPanning) return;

    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;

    const scale = Math.min(canvas.width, canvas.height) * view.zoom;
    const dpr = window.devicePixelRatio || 1;

    view.centerX -= (dx * dpr) / scale;
    view.centerY -= (dy * dpr) / scale;

    console.log('Pan:', view.centerX.toFixed(3), view.centerY.toFixed(3), 'scale:', scale);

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
    view.centerX = 0.5;
    view.centerY = 0.5;
    view.zoom = 1;
    updateProjection();
  });

  resetBtn.addEventListener('click', () => {
    view.centerX = 0.5;
    view.centerY = 0.5;
    view.zoom = 1;
    updateProjection();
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

    // Initialize or update projection when canvas size changes
    if (resized || !initialized) {
      if (canvas.width > 0 && canvas.height > 0) {
        console.log('Canvas size:', canvas.width, 'x', canvas.height);
        updateProjection();
        initialized = true;
      }
    }

    render(state, view);

    const avgFrameTime = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
    const fps = 1000 / avgFrameTime;
    fpsEl.textContent = fps.toFixed(1);
    fpsEl.style.color = fps >= 55 ? '#3fb950' : fps >= 30 ? '#d29922' : '#f85149';
    zoomEl.textContent = `${view.zoom.toFixed(1)}x`;
    panXEl.textContent = view.centerX.toFixed(2);
    panYEl.textContent = view.centerY.toFixed(2);

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

main();
