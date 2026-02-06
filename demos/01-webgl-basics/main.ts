/**
 * Demo 01: WebGL Basics
 * Basic WebGL point rendering with shaders
 */

// Vertex shader - positions points and sets size
const vertexShaderSource = `
  attribute vec2 a_position;
  attribute vec3 a_color;

  uniform vec2 u_resolution;
  uniform float u_pointSize;

  varying vec3 v_color;

  void main() {
    // Convert from pixels to clip space (-1 to 1)
    vec2 clipSpace = (a_position / u_resolution) * 2.0 - 1.0;
    clipSpace.y *= -1.0; // Flip Y

    gl_Position = vec4(clipSpace, 0.0, 1.0);
    gl_PointSize = u_pointSize;
    v_color = a_color;
  }
`;

// Fragment shader - renders circular points with anti-aliasing
const fragmentShaderSource = `
  precision mediump float;

  varying vec3 v_color;

  void main() {
    // gl_PointCoord is (0,0) to (1,1) within the point
    vec2 coord = gl_PointCoord - vec2(0.5);
    float dist = length(coord);

    // Circle with soft edge
    float radius = 0.5;
    float edge = 0.05;
    float alpha = 1.0 - smoothstep(radius - edge, radius, dist);

    if (alpha < 0.01) {
      discard;
    }

    gl_FragColor = vec4(v_color, alpha);
  }
`;

interface WebGLState {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  positionBuffer: WebGLBuffer;
  colorBuffer: WebGLBuffer;
  uniforms: {
    resolution: WebGLUniformLocation;
    pointSize: WebGLUniformLocation;
  };
  attributes: {
    position: number;
    color: number;
  };
  pointCount: number;
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed: ${info}`);
  }

  return shader;
}

function createProgram(gl: WebGLRenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);

  const program = gl.createProgram()!;
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program);
    throw new Error(`Program linking failed: ${info}`);
  }

  return program;
}

function initWebGL(canvas: HTMLCanvasElement): WebGLState {
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    preserveDrawingBuffer: false,
  });

  if (!gl) {
    throw new Error('WebGL not supported');
  }

  const program = createProgram(gl, vertexShaderSource, fragmentShaderSource);

  const state: WebGLState = {
    gl,
    program,
    positionBuffer: gl.createBuffer()!,
    colorBuffer: gl.createBuffer()!,
    uniforms: {
      resolution: gl.getUniformLocation(program, 'u_resolution')!,
      pointSize: gl.getUniformLocation(program, 'u_pointSize')!,
    },
    attributes: {
      position: gl.getAttribLocation(program, 'a_position'),
      color: gl.getAttribLocation(program, 'a_color'),
    },
    pointCount: 0,
  };

  // Enable blending for anti-aliased edges
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  return state;
}

function generateRandomPoints(count: number, width: number, height: number): { positions: Float32Array; colors: Float32Array } {
  const positions = new Float32Array(count * 2);
  const colors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    // Random position
    positions[i * 2] = Math.random() * width;
    positions[i * 2 + 1] = Math.random() * height;

    // Random color (HSL to RGB for nice colors)
    const hue = Math.random();
    const sat = 0.7 + Math.random() * 0.3;
    const light = 0.5 + Math.random() * 0.2;

    // Simple HSL to RGB
    const c = (1 - Math.abs(2 * light - 1)) * sat;
    const x = c * (1 - Math.abs((hue * 6) % 2 - 1));
    const m = light - c / 2;

    let r = 0, g = 0, b = 0;
    const h = hue * 6;
    if (h < 1) { r = c; g = x; }
    else if (h < 2) { r = x; g = c; }
    else if (h < 3) { g = c; b = x; }
    else if (h < 4) { g = x; b = c; }
    else if (h < 5) { r = x; b = c; }
    else { r = c; b = x; }

    colors[i * 3] = r + m;
    colors[i * 3 + 1] = g + m;
    colors[i * 3 + 2] = b + m;
  }

  return { positions, colors };
}

function updateBuffers(state: WebGLState, positions: Float32Array, colors: Float32Array) {
  const { gl, positionBuffer, colorBuffer } = state;

  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);

  state.pointCount = positions.length / 2;
}

function render(state: WebGLState, pointSize: number) {
  const { gl, program, positionBuffer, colorBuffer, uniforms, attributes, pointCount } = state;

  // Clear
  gl.clearColor(0.04, 0.04, 0.08, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  if (pointCount === 0) return;

  // Use program
  gl.useProgram(program);

  // Set uniforms
  gl.uniform2f(uniforms.resolution, gl.canvas.width, gl.canvas.height);
  gl.uniform1f(uniforms.pointSize, pointSize * window.devicePixelRatio);

  // Bind position buffer
  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.enableVertexAttribArray(attributes.position);
  gl.vertexAttribPointer(attributes.position, 2, gl.FLOAT, false, 0, 0);

  // Bind color buffer
  gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
  gl.enableVertexAttribArray(attributes.color);
  gl.vertexAttribPointer(attributes.color, 3, gl.FLOAT, false, 0, 0);

  // Draw!
  gl.drawArrays(gl.POINTS, 0, pointCount);
}

function resizeCanvas(canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
  const dpr = window.devicePixelRatio || 1;
  const displayWidth = canvas.clientWidth;
  const displayHeight = canvas.clientHeight;

  if (canvas.width !== displayWidth * dpr || canvas.height !== displayHeight * dpr) {
    canvas.width = displayWidth * dpr;
    canvas.height = displayHeight * dpr;
    gl.viewport(0, 0, canvas.width, canvas.height);
    return true;
  }
  return false;
}

// Main
function main() {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const statsEl = document.getElementById('stats')!;
  const pointCountInput = document.getElementById('pointCount') as HTMLInputElement;
  const pointCountValue = document.getElementById('pointCountValue')!;
  const pointSizeInput = document.getElementById('pointSize') as HTMLInputElement;
  const pointSizeValue = document.getElementById('pointSizeValue')!;

  const state = initWebGL(canvas);
  let pointSize = 6;

  // Generate initial data
  function regeneratePoints(count: number) {
    resizeCanvas(canvas, state.gl);
    const { positions, colors } = generateRandomPoints(count, canvas.width, canvas.height);
    updateBuffers(state, positions, colors);
  }

  regeneratePoints(1000);

  // FPS tracking
  let frameCount = 0;
  let lastFpsTime = performance.now();
  let fps = 0;
  let frameTime = 0;

  // Render loop
  function loop() {
    const frameStart = performance.now();

    resizeCanvas(canvas, state.gl);
    render(state, pointSize);

    // FPS calculation
    frameCount++;
    const now = performance.now();
    frameTime = now - frameStart;

    if (now - lastFpsTime >= 1000) {
      fps = frameCount;
      frameCount = 0;
      lastFpsTime = now;
    }

    statsEl.textContent = `FPS: ${fps} | Frame time: ${frameTime.toFixed(2)}ms | Points: ${state.pointCount.toLocaleString()}`;

    requestAnimationFrame(loop);
  }

  loop();

  // Controls
  pointCountInput.addEventListener('input', () => {
    const count = parseInt(pointCountInput.value);
    pointCountValue.textContent = count.toString();
    regeneratePoints(count);
  });

  pointSizeInput.addEventListener('input', () => {
    pointSize = parseInt(pointSizeInput.value);
    pointSizeValue.textContent = pointSize.toString();
  });

  // Handle resize
  window.addEventListener('resize', () => {
    regeneratePoints(state.pointCount);
  });
}

main();
