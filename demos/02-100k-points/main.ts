/**
 * Demo 02: 100k Points Stress Test
 * Tests WebGL performance with large datasets
 */

const vertexShaderSource = `
  attribute vec2 a_position;
  attribute vec4 a_color;

  uniform vec2 u_resolution;
  uniform float u_pointSize;
  uniform float u_time;

  varying vec4 v_color;

  void main() {
    vec2 pos = a_position;

    // Optional: subtle animation
    #ifdef ANIMATE
    pos.x += sin(u_time * 2.0 + a_position.y * 0.01) * 2.0;
    pos.y += cos(u_time * 2.0 + a_position.x * 0.01) * 2.0;
    #endif

    vec2 clipSpace = (pos / u_resolution) * 2.0 - 1.0;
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

    if (alpha < 0.01) {
      discard;
    }

    gl_FragColor = vec4(v_color.rgb, v_color.a * alpha);
  }
`;

interface State {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  positionBuffer: WebGLBuffer;
  colorBuffer: WebGLBuffer;
  uniforms: Record<string, WebGLUniformLocation>;
  attributes: Record<string, number>;
  pointCount: number;
  animating: boolean;
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) || 'Shader error');
  }
  return shader;
}

function createProgram(gl: WebGLRenderingContext): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertexShaderSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource);
  const program = gl.createProgram()!;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || 'Program error');
  }
  return program;
}

function initGL(canvas: HTMLCanvasElement): State {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false })!;
  const program = createProgram(gl);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  return {
    gl,
    program,
    positionBuffer: gl.createBuffer()!,
    colorBuffer: gl.createBuffer()!,
    uniforms: {
      resolution: gl.getUniformLocation(program, 'u_resolution')!,
      pointSize: gl.getUniformLocation(program, 'u_pointSize')!,
      time: gl.getUniformLocation(program, 'u_time')!,
    },
    attributes: {
      position: gl.getAttribLocation(program, 'a_position'),
      color: gl.getAttribLocation(program, 'a_color'),
    },
    pointCount: 0,
    animating: false,
  };
}

function generateData(count: number, width: number, height: number) {
  const positions = new Float32Array(count * 2);
  const colors = new Float32Array(count * 4);

  // Generate clustered data for visual interest
  const clusters = [
    { x: width * 0.25, y: height * 0.25, r: Math.min(width, height) * 0.2 },
    { x: width * 0.75, y: height * 0.25, r: Math.min(width, height) * 0.15 },
    { x: width * 0.5, y: height * 0.6, r: Math.min(width, height) * 0.25 },
    { x: width * 0.2, y: height * 0.8, r: Math.min(width, height) * 0.12 },
    { x: width * 0.8, y: height * 0.75, r: Math.min(width, height) * 0.18 },
  ];

  for (let i = 0; i < count; i++) {
    // Pick a cluster or random position
    const useCluster = Math.random() > 0.2;

    if (useCluster) {
      const cluster = clusters[Math.floor(Math.random() * clusters.length)];
      const angle = Math.random() * Math.PI * 2;
      const dist = Math.random() * cluster.r;
      positions[i * 2] = cluster.x + Math.cos(angle) * dist;
      positions[i * 2 + 1] = cluster.y + Math.sin(angle) * dist;
    } else {
      positions[i * 2] = Math.random() * width;
      positions[i * 2 + 1] = Math.random() * height;
    }

    // Color based on position (creates gradient effect)
    const hue = (positions[i * 2] / width + positions[i * 2 + 1] / height) * 0.5;
    const [r, g, b] = hslToRgb(hue, 0.8, 0.6);
    colors[i * 4] = r;
    colors[i * 4 + 1] = g;
    colors[i * 4 + 2] = b;
    colors[i * 4 + 3] = 0.7; // Alpha
  }

  return { positions, colors };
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

function uploadData(state: State, positions: Float32Array, colors: Float32Array) {
  const { gl, positionBuffer, colorBuffer } = state;

  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);

  state.pointCount = positions.length / 2;
}

function render(state: State, time: number) {
  const { gl, program, positionBuffer, colorBuffer, uniforms, attributes, pointCount } = state;

  gl.clearColor(0.03, 0.03, 0.06, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  if (pointCount === 0) return;

  gl.useProgram(program);

  // Calculate point size based on count (smaller when more points)
  const baseSize = 4;
  const scaleFactor = Math.max(0.5, 1 - Math.log10(pointCount) / 7);
  const pointSize = baseSize * scaleFactor * window.devicePixelRatio;

  gl.uniform2f(uniforms.resolution, gl.canvas.width, gl.canvas.height);
  gl.uniform1f(uniforms.pointSize, pointSize);
  gl.uniform1f(uniforms.time, time);

  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.enableVertexAttribArray(attributes.position);
  gl.vertexAttribPointer(attributes.position, 2, gl.FLOAT, false, 0, 0);

  gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
  gl.enableVertexAttribArray(attributes.color);
  gl.vertexAttribPointer(attributes.color, 4, gl.FLOAT, false, 0, 0);

  gl.drawArrays(gl.POINTS, 0, pointCount);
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function main() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const fpsEl = document.getElementById('fps')!;
  const frameTimeEl = document.getElementById('frameTime')!;
  const pointsEl = document.getElementById('points')!;
  const memoryEl = document.getElementById('memory')!;
  const loadTimeEl = document.getElementById('loadTime')!;
  const pointCountSelect = document.getElementById('pointCount') as HTMLSelectElement;
  const regenerateBtn = document.getElementById('regenerate') as HTMLButtonElement;
  const toggleAnimBtn = document.getElementById('toggleAnimation') as HTMLButtonElement;

  const state = initGL(canvas);

  function loadPoints(count: number) {
    const loadStart = performance.now();

    resizeCanvas(canvas, state.gl);
    const { positions, colors } = generateData(count, canvas.width, canvas.height);
    uploadData(state, positions, colors);

    const loadTime = performance.now() - loadStart;
    loadTimeEl.textContent = `${loadTime.toFixed(1)}ms`;

    // Estimate GPU memory (positions + colors)
    const memoryBytes = positions.byteLength + colors.byteLength;
    memoryEl.textContent = formatBytes(memoryBytes);
    pointsEl.textContent = count.toLocaleString();
  }

  loadPoints(100000);

  // FPS tracking
  const frameTimes: number[] = [];
  let lastTime = performance.now();
  let fps = 0;

  function loop(time: number) {
    const frameStart = performance.now();
    const dt = frameStart - lastTime;
    lastTime = frameStart;

    resizeCanvas(canvas, state.gl);
    render(state, state.animating ? time / 1000 : 0);

    // Track frame times
    frameTimes.push(dt);
    if (frameTimes.length > 60) frameTimes.shift();

    const avgFrameTime = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
    fps = 1000 / avgFrameTime;

    fpsEl.textContent = fps.toFixed(1);
    fpsEl.style.color = fps >= 55 ? '#3fb950' : fps >= 30 ? '#d29922' : '#f85149';
    frameTimeEl.textContent = `${avgFrameTime.toFixed(2)}ms`;

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);

  // Controls
  pointCountSelect.addEventListener('change', () => {
    loadPoints(parseInt(pointCountSelect.value));
  });

  regenerateBtn.addEventListener('click', () => {
    loadPoints(state.pointCount);
  });

  toggleAnimBtn.addEventListener('click', () => {
    state.animating = !state.animating;
    toggleAnimBtn.classList.toggle('active', state.animating);
  });

  window.addEventListener('resize', () => {
    if (resizeCanvas(canvas, state.gl)) {
      loadPoints(state.pointCount);
    }
  });
}

main();
