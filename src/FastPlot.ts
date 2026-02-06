/**
 * FastPlot - High-performance scatter plot with WebGL
 */

import type {
  PlotOptions,
  ViewState,
  DataPoint,
  ColorField,
  Annotation,
  AnnotationHandle,
  ExportOptions,
  HoverEvent,
  ClickEvent,
} from './types';

// Shaders
const POINT_VERTEX_SHADER = `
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

const POINT_FRAGMENT_SHADER = `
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

const LINE_VERTEX_SHADER = `
  attribute vec2 a_position;
  uniform vec2 u_resolution;

  void main() {
    vec2 clipSpace = (a_position / u_resolution) * 2.0 - 1.0;
    clipSpace.y *= -1.0;
    gl_Position = vec4(clipSpace, 0.0, 1.0);
  }
`;

const LINE_FRAGMENT_SHADER = `
  precision mediump float;
  uniform vec4 u_color;
  void main() {
    gl_FragColor = u_color;
  }
`;

// Mercator projection helpers
function mercatorX(lon: number): number {
  return (lon + 180) / 360;
}

function mercatorY(lat: number): number {
  const latRad = (lat * Math.PI) / 180;
  return (1 - Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / Math.PI) / 2;
}

function inverseMercatorX(x: number): number {
  return x * 360 - 180;
}

function inverseMercatorY(y: number): number {
  return (Math.atan(Math.sinh((1 - 2 * y) * Math.PI)) * 180) / Math.PI;
}

// Color utilities
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h * 6) % 2) - 1));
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

interface GLState {
  gl: WebGLRenderingContext;
  pointProgram: WebGLProgram;
  lineProgram: WebGLProgram;
  positionBuffer: WebGLBuffer;
  colorBuffer: WebGLBuffer;
  lineBuffer: WebGLBuffer;
  coastlineBuffer: WebGLBuffer;
}

interface StoredAnnotation {
  id: string;
  annotation: Annotation;
}

export class FastPlot {
  private options: Required<PlotOptions>;
  private container: HTMLElement;
  private wrapper: HTMLElement;
  private canvas: HTMLCanvasElement;
  private annotationLayer: HTMLElement;
  private glState: GLState;
  private view: ViewState;
  private dpr: number;
  private width: number;
  private height: number;

  private points: DataPoint[] = [];
  private pointColors: Float32Array = new Float32Array(0);
  private colorField: ColorField = 'lat';
  private colorRanges: Record<ColorField, [number, number]> = {
    lat: [-80, 80],
    lon: [-180, 180],
    time: [0, 1],
    heading: [0, 360],
    pitch: [-90, 90],
    roll: [-180, 180],
  };

  private coastlinesX: Float32Array = new Float32Array(0);
  private coastlinesY: Float32Array = new Float32Array(0);

  private annotations: StoredAnnotation[] = [];
  private annotationIdCounter = 0;
  private annotationsVisible = true;

  private quadtree: any = null;
  private hoveredPoint: DataPoint | null = null;

  private hoverCallbacks: Array<(e: HoverEvent) => void> = [];
  private clickCallbacks: Array<(e: ClickEvent) => void> = [];

  private isPanning = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private animationId: number | null = null;
  private destroyed = false;

  constructor(options: PlotOptions) {
    this.options = {
      width: options.width ?? 800,
      height: options.height ?? 500,
      title: options.title ?? '',
      xLabel: options.xLabel ?? (options.projection === 'mercator' ? 'Longitude' : 'X'),
      yLabel: options.yLabel ?? (options.projection === 'mercator' ? 'Latitude' : 'Y'),
      projection: options.projection ?? 'none',
      coastlines: options.coastlines ?? (options.projection === 'mercator'),
      container: options.container,
    };

    this.container = options.container;
    this.dpr = window.devicePixelRatio || 1;
    this.width = this.options.width * this.dpr;
    this.height = this.options.height * this.dpr;

    this.view = { centerX: 0.5, centerY: 0.5, zoom: 1 };

    this.wrapper = this.createDOM();
    this.canvas = this.wrapper.querySelector('canvas')!;
    this.annotationLayer = this.wrapper.querySelector('.fp-annotation-layer')!;
    this.glState = this.initGL();

    this.setupEventListeners();
    this.startRenderLoop();
  }

  private createDOM(): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'fp-wrapper';
    wrapper.innerHTML = `
      <style>
        .fp-wrapper { position: relative; display: inline-block; background: white; border: 1px solid #e5e7eb; border-radius: 8px; padding: 1rem; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
        .fp-title { text-align: center; font-size: 1.1rem; font-weight: 600; margin-bottom: 0.5rem; color: #1f2937; }
        .fp-plot-area { position: relative; display: flex; }
        .fp-y-axis { width: 60px; display: flex; flex-direction: column; justify-content: space-between; padding-right: 8px; text-align: right; font-size: 0.75rem; color: #6b7280; font-family: monospace; }
        .fp-y-label { position: absolute; left: -10px; top: 50%; transform: rotate(-90deg) translateX(-50%); transform-origin: left center; font-size: 0.8rem; color: #374151; white-space: nowrap; }
        .fp-canvas-wrapper { position: relative; border: 1px solid #e5e7eb; }
        .fp-canvas { display: block; cursor: crosshair; }
        .fp-canvas:active { cursor: grabbing; }
        .fp-x-axis { display: flex; justify-content: space-between; margin-left: 60px; padding-top: 8px; font-size: 0.75rem; color: #6b7280; font-family: monospace; }
        .fp-x-label { text-align: center; margin-left: 60px; margin-top: 4px; font-size: 0.8rem; color: #374151; }
        .fp-annotation-layer { position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; overflow: hidden; }
        .fp-annotation-text { position: absolute; font-size: 11px; font-weight: 500; color: #fff; background: rgba(220, 38, 38, 0.9); padding: 2px 6px; border-radius: 3px; white-space: nowrap; transform: translate(-50%, -100%); margin-top: -6px; }
        .fp-annotation-icon { position: absolute; transform: translate(-50%, -50%); }
        .fp-tooltip { position: fixed; background: rgba(0,0,0,0.85); color: white; border-radius: 4px; padding: 0.5rem 0.75rem; font-family: monospace; font-size: 0.75rem; pointer-events: none; z-index: 1000; white-space: pre; display: none; }
        .fp-tooltip.visible { display: block; }
      </style>
      ${this.options.title ? `<div class="fp-title">${this.options.title}</div>` : ''}
      <div class="fp-plot-area">
        <div class="fp-y-axis"></div>
        <span class="fp-y-label">${this.options.yLabel}</span>
        <div class="fp-canvas-wrapper">
          <canvas class="fp-canvas" width="${this.width}" height="${this.height}" style="width:${this.options.width}px;height:${this.options.height}px;"></canvas>
          <div class="fp-annotation-layer"></div>
        </div>
      </div>
      <div class="fp-x-axis"></div>
      <div class="fp-x-label">${this.options.xLabel}</div>
      <div class="fp-tooltip"></div>
    `;
    this.container.appendChild(wrapper);
    return wrapper;
  }

  private createShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader)!);
    }
    return shader;
  }

  private createProgram(gl: WebGLRenderingContext, vs: string, fs: string): WebGLProgram {
    const program = gl.createProgram()!;
    gl.attachShader(program, this.createShader(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(program, this.createShader(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program)!);
    }
    return program;
  }

  private initGL(): GLState {
    const gl = this.canvas.getContext('webgl', {
      alpha: false,
      antialias: true,
      preserveDrawingBuffer: true,
    })!;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.viewport(0, 0, this.width, this.height);

    return {
      gl,
      pointProgram: this.createProgram(gl, POINT_VERTEX_SHADER, POINT_FRAGMENT_SHADER),
      lineProgram: this.createProgram(gl, LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER),
      positionBuffer: gl.createBuffer()!,
      colorBuffer: gl.createBuffer()!,
      lineBuffer: gl.createBuffer()!,
      coastlineBuffer: gl.createBuffer()!,
    };
  }

  private setupEventListeners(): void {
    const canvas = this.canvas;

    canvas.addEventListener('mousedown', (e) => {
      this.isPanning = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    });

    canvas.addEventListener('mousemove', (e) => {
      if (this.isPanning) {
        const dx = (e.clientX - this.lastMouseX) * this.dpr;
        const dy = (e.clientY - this.lastMouseY) * this.dpr;
        const scale = Math.min(this.width, this.height) * this.view.zoom;
        this.view.centerX -= dx / scale;
        this.view.centerY -= dy / scale;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
      } else {
        this.handleHover(e);
      }
    });

    canvas.addEventListener('mouseup', () => { this.isPanning = false; });
    canvas.addEventListener('mouseleave', () => {
      this.isPanning = false;
      this.updateTooltip(null, 0, 0);
    });

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = (e.clientX - rect.left) * this.dpr;
      const my = (e.clientY - rect.top) * this.dpr;
      const s1 = Math.min(this.width, this.height) * this.view.zoom;
      const dx = this.view.centerX + (mx - this.width / 2) / s1;
      const dy = this.view.centerY + (my - this.height / 2) / s1;
      const newZoom = Math.max(0.5, Math.min(50, this.view.zoom * Math.exp(-e.deltaY * 0.002)));
      const s2 = Math.min(this.width, this.height) * newZoom;
      this.view.centerX = dx - (mx - this.width / 2) / s2;
      this.view.centerY = dy - (my - this.height / 2) / s2;
      this.view.zoom = newZoom;
    });

    canvas.addEventListener('dblclick', () => this.resetView());

    canvas.addEventListener('click', (e) => {
      if (this.hoveredPoint && this.clickCallbacks.length > 0) {
        const rect = canvas.getBoundingClientRect();
        const event: ClickEvent = {
          point: this.hoveredPoint,
          screenX: e.clientX - rect.left,
          screenY: e.clientY - rect.top,
        };
        this.clickCallbacks.forEach((cb) => cb(event));
      }
    });
  }

  private handleHover(e: MouseEvent): void {
    if (!this.quadtree || this.points.length === 0) return;

    const rect = this.canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) * this.dpr;
    const my = (e.clientY - rect.top) * this.dpr;

    const scale = Math.min(this.width, this.height) * this.view.zoom;
    const dataX = this.view.centerX + (mx - this.width / 2) / scale;
    const dataY = this.view.centerY + (my - this.height / 2) / scale;

    const searchRadius = 10 / scale;
    const found = this.quadtree.find(dataX, dataY, searchRadius);

    this.hoveredPoint = found || null;
    this.updateTooltip(found, e.clientX, e.clientY);

    if (this.hoverCallbacks.length > 0) {
      const event: HoverEvent = {
        point: found || null,
        screenX: e.clientX - rect.left,
        screenY: e.clientY - rect.top,
      };
      this.hoverCallbacks.forEach((cb) => cb(event));
    }
  }

  private updateTooltip(point: DataPoint | null, clientX: number, clientY: number): void {
    const tooltip = this.wrapper.querySelector('.fp-tooltip') as HTMLElement;
    if (!point) {
      tooltip.classList.remove('visible');
      return;
    }

    tooltip.classList.add('visible');
    tooltip.style.left = `${clientX + 12}px`;
    tooltip.style.top = `${clientY + 12}px`;

    if (this.options.projection === 'mercator') {
      tooltip.textContent = `Lat: ${point.lat.toFixed(4)}°\nLon: ${point.lon.toFixed(4)}°\nTime: ${point.time.toFixed(2)}\nHeading: ${point.heading.toFixed(1)}°\nPitch: ${point.pitch.toFixed(1)}°\nRoll: ${point.roll.toFixed(1)}°`;
    } else {
      tooltip.textContent = `X: ${point.lon.toFixed(4)}\nY: ${point.lat.toFixed(4)}\nTime: ${point.time.toFixed(2)}`;
    }
  }

  private geoToScreen(lat: number, lon: number): { x: number; y: number } {
    const scale = Math.min(this.width, this.height) * this.view.zoom;
    const projX = this.options.projection === 'mercator' ? mercatorX(lon) : (lon + 180) / 360;
    const projY = this.options.projection === 'mercator' ? mercatorY(lat) : (90 - lat) / 180;
    return {
      x: projX * scale + this.width / 2 - this.view.centerX * scale,
      y: projY * scale + this.height / 2 - this.view.centerY * scale,
    };
  }

  private projectPoints(): Float32Array {
    const out = new Float32Array(this.points.length * 2);
    const scale = Math.min(this.width, this.height) * this.view.zoom;
    const ox = this.width / 2 - this.view.centerX * scale;
    const oy = this.height / 2 - this.view.centerY * scale;
    for (let i = 0; i < this.points.length; i++) {
      out[i * 2] = this.points[i].x * scale + ox;
      out[i * 2 + 1] = this.points[i].y * scale + oy;
    }
    return out;
  }

  private updateColors(): void {
    const colors = new Float32Array(this.points.length * 4);
    const [min, max] = this.colorRanges[this.colorField];

    for (let i = 0; i < this.points.length; i++) {
      const val = this.points[i][this.colorField];
      const t = Math.max(0, Math.min(1, (val - min) / (max - min)));
      const hue = 0.7 - t * 0.7; // Blue to red
      const [r, g, b] = hslToRgb(hue, 0.7, 0.5);
      colors[i * 4] = r;
      colors[i * 4 + 1] = g;
      colors[i * 4 + 2] = b;
      colors[i * 4 + 3] = 0.8;
    }

    this.pointColors = colors;
    const { gl, colorBuffer } = this.glState;
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
  }

  private render(): void {
    const { gl, pointProgram, lineProgram, positionBuffer, colorBuffer, lineBuffer, coastlineBuffer } = this.glState;

    gl.clearColor(0.98, 0.98, 0.98, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // Coastlines
    if (this.options.coastlines && this.coastlinesX.length > 0) {
      const coastPos = this.projectCoastlines();
      gl.useProgram(lineProgram);
      gl.uniform2f(gl.getUniformLocation(lineProgram, 'u_resolution'), this.width, this.height);
      gl.bindBuffer(gl.ARRAY_BUFFER, coastlineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, coastPos, gl.DYNAMIC_DRAW);
      gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), 0.7, 0.7, 0.7, 1.0);
      const aLine = gl.getAttribLocation(lineProgram, 'a_position');
      gl.enableVertexAttribArray(aLine);
      gl.vertexAttribPointer(aLine, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.LINES, 0, coastPos.length / 2);
    }

    // Annotation lines/rects
    if (this.annotationsVisible) {
      this.renderAnnotationShapes();
    }

    // Points
    if (this.points.length > 0) {
      const ptPos = this.projectPoints();
      gl.useProgram(pointProgram);
      gl.uniform2f(gl.getUniformLocation(pointProgram, 'u_resolution'), this.width, this.height);
      gl.uniform1f(gl.getUniformLocation(pointProgram, 'u_pointSize'), 4 * this.dpr);

      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, ptPos, gl.DYNAMIC_DRAW);
      const aPos = gl.getAttribLocation(pointProgram, 'a_position');
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
      const aCol = gl.getAttribLocation(pointProgram, 'a_color');
      gl.enableVertexAttribArray(aCol);
      gl.vertexAttribPointer(aCol, 4, gl.FLOAT, false, 0, 0);

      gl.drawArrays(gl.POINTS, 0, this.points.length);
    }

    this.updateAxisLabels();
    this.updateTextAnnotations();
  }

  private projectCoastlines(): Float32Array {
    const out = new Float32Array(this.coastlinesX.length * 2);
    const scale = Math.min(this.width, this.height) * this.view.zoom;
    const ox = this.width / 2 - this.view.centerX * scale;
    const oy = this.height / 2 - this.view.centerY * scale;
    for (let i = 0; i < this.coastlinesX.length; i++) {
      out[i * 2] = this.coastlinesX[i] * scale + ox;
      out[i * 2 + 1] = this.coastlinesY[i] * scale + oy;
    }
    return out;
  }

  private renderAnnotationShapes(): void {
    const { gl, lineProgram, lineBuffer } = this.glState;
    gl.useProgram(lineProgram);
    gl.uniform2f(gl.getUniformLocation(lineProgram, 'u_resolution'), this.width, this.height);
    const aPos = gl.getAttribLocation(lineProgram, 'a_position');
    gl.enableVertexAttribArray(aPos);

    for (const { annotation: ann } of this.annotations) {
      if (ann.type === 'line') {
        const verts: number[] = [];
        for (let i = 0; i < ann.points.length - 1; i++) {
          const p1 = this.geoToScreen(ann.points[i].lat, ann.points[i].lon);
          const p2 = this.geoToScreen(ann.points[i + 1].lat, ann.points[i + 1].lon);
          verts.push(p1.x, p1.y, p2.x, p2.y);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
        const c = ann.color ?? [0.9, 0.2, 0.2, 0.8];
        gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), ...c);
        gl.drawArrays(gl.LINES, 0, verts.length / 2);
      } else if (ann.type === 'rect') {
        const p1 = this.geoToScreen(ann.lat1, ann.lon1);
        const p2 = this.geoToScreen(ann.lat2, ann.lon2);
        const verts = new Float32Array([
          p1.x, p1.y, p2.x, p1.y,
          p2.x, p1.y, p2.x, p2.y,
          p2.x, p2.y, p1.x, p2.y,
          p1.x, p2.y, p1.x, p1.y,
        ]);
        gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
        const c = ann.color ?? [0.2, 0.5, 1.0, 0.5];
        gl.uniform4f(gl.getUniformLocation(lineProgram, 'u_color'), ...c);
        gl.drawArrays(gl.LINES, 0, 8);
      }
    }
  }

  private updateTextAnnotations(): void {
    this.annotationLayer.innerHTML = '';
    if (!this.annotationsVisible) return;

    for (const { annotation: ann } of this.annotations) {
      if (ann.type === 'text') {
        const pos = this.geoToScreen(ann.lat, ann.lon);
        const cssX = pos.x / this.dpr;
        const cssY = pos.y / this.dpr;
        if (cssX < -50 || cssX > this.options.width + 50 || cssY < -50 || cssY > this.options.height + 50) continue;
        const el = document.createElement('div');
        el.className = 'fp-annotation-text';
        el.textContent = ann.text;
        if (ann.backgroundColor) el.style.background = ann.backgroundColor;
        if (ann.color) el.style.color = ann.color;
        el.style.left = `${cssX}px`;
        el.style.top = `${cssY}px`;
        this.annotationLayer.appendChild(el);
      } else if (ann.type === 'icon') {
        const pos = this.geoToScreen(ann.lat, ann.lon);
        const cssX = pos.x / this.dpr;
        const cssY = pos.y / this.dpr;
        if (cssX < -50 || cssX > this.options.width + 50 || cssY < -50 || cssY > this.options.height + 50) continue;
        const el = document.createElement('div');
        el.className = 'fp-annotation-icon';
        el.innerHTML = ann.svg;
        el.style.left = `${cssX}px`;
        el.style.top = `${cssY}px`;
        if (ann.rotation) el.style.transform = `translate(-50%, -50%) rotate(${ann.rotation}deg)`;
        if (ann.scale) el.style.transform += ` scale(${ann.scale})`;
        this.annotationLayer.appendChild(el);
      }
    }
  }

  private updateAxisLabels(): void {
    const scale = Math.min(this.width, this.height) * this.view.zoom;
    const ox = this.width / 2 - this.view.centerX * scale;
    const oy = this.height / 2 - this.view.centerY * scale;

    let xMin: number, xMax: number, yMin: number, yMax: number;

    if (this.options.projection === 'mercator') {
      xMin = inverseMercatorX((0 - ox) / scale);
      xMax = inverseMercatorX((this.width - ox) / scale);
      yMax = inverseMercatorY((0 - oy) / scale);
      yMin = inverseMercatorY((this.height - oy) / scale);
    } else {
      xMin = (0 - ox) / scale * 360 - 180;
      xMax = (this.width - ox) / scale * 360 - 180;
      yMax = 90 - (0 - oy) / scale * 180;
      yMin = 90 - (this.height - oy) / scale * 180;
    }

    const xAxis = this.wrapper.querySelector('.fp-x-axis')!;
    const yAxis = this.wrapper.querySelector('.fp-y-axis')!;

    xAxis.innerHTML = '';
    for (let i = 0; i <= 4; i++) {
      const val = xMin + (xMax - xMin) * (i / 4);
      const span = document.createElement('span');
      span.textContent = this.options.projection === 'mercator' ? `${val.toFixed(0)}°` : val.toFixed(1);
      xAxis.appendChild(span);
    }

    yAxis.innerHTML = '';
    for (let i = 0; i <= 4; i++) {
      const val = yMax - (yMax - yMin) * (i / 4);
      const span = document.createElement('span');
      span.textContent = this.options.projection === 'mercator' ? `${val.toFixed(0)}°` : val.toFixed(1);
      yAxis.appendChild(span);
    }
  }

  private startRenderLoop(): void {
    const loop = () => {
      if (this.destroyed) return;
      this.render();
      this.animationId = requestAnimationFrame(loop);
    };
    this.animationId = requestAnimationFrame(loop);
  }

  // Public API

  setData(data: ArrayBuffer | Float32Array): void {
    const floats = data instanceof Float32Array ? data : new Float32Array(data);
    this.points = [];

    for (let i = 0; i < floats.length / 6; i++) {
      const lat = floats[i * 6];
      const lon = floats[i * 6 + 1];
      const time = floats[i * 6 + 2];
      const heading = floats[i * 6 + 3];
      const pitch = floats[i * 6 + 4];
      const roll = floats[i * 6 + 5];

      const x = this.options.projection === 'mercator' ? mercatorX(lon) : (lon + 180) / 360;
      const y = this.options.projection === 'mercator' ? mercatorY(lat) : (90 - lat) / 180;

      this.points.push({ lat, lon, time, heading, pitch, roll, x, y, index: i });
    }

    // Update color ranges
    if (this.points.length > 0) {
      const fields: ColorField[] = ['time', 'heading', 'pitch', 'roll'];
      for (const field of fields) {
        const vals = this.points.map((p) => p[field]);
        this.colorRanges[field] = [Math.min(...vals), Math.max(...vals)];
      }
    }

    this.updateColors();
    this.buildQuadtree();
  }

  private buildQuadtree(): void {
    // Simple quadtree implementation for hover detection
    const d3Quadtree = (window as any).d3?.quadtree;
    if (d3Quadtree) {
      this.quadtree = d3Quadtree()
        .x((d: DataPoint) => d.x)
        .y((d: DataPoint) => d.y)
        .addAll(this.points);
    } else {
      // Fallback: build a simple spatial index
      this.quadtree = {
        find: (x: number, y: number, radius: number) => {
          let closest: DataPoint | null = null;
          let closestDist = radius * radius;
          for (const p of this.points) {
            const dx = p.x - x;
            const dy = p.y - y;
            const d = dx * dx + dy * dy;
            if (d < closestDist) {
              closestDist = d;
              closest = p;
            }
          }
          return closest;
        },
      };
    }
  }

  setColorBy(field: ColorField): void {
    this.colorField = field;
    this.updateColors();
  }

  setColorRange(field: ColorField, min: number, max: number): void {
    this.colorRanges[field] = [min, max];
    if (this.colorField === field) {
      this.updateColors();
    }
  }

  addAnnotation(annotation: Annotation): AnnotationHandle {
    const id = `ann_${++this.annotationIdCounter}`;
    const stored: StoredAnnotation = { id, annotation: { ...annotation } };
    this.annotations.push(stored);

    return {
      id,
      update: (partial: Partial<Annotation>) => {
        Object.assign(stored.annotation, partial);
      },
      remove: () => {
        const idx = this.annotations.findIndex((a) => a.id === id);
        if (idx >= 0) this.annotations.splice(idx, 1);
      },
    };
  }

  removeAnnotation(id: string): void {
    const idx = this.annotations.findIndex((a) => a.id === id);
    if (idx >= 0) this.annotations.splice(idx, 1);
  }

  clearAnnotations(): void {
    this.annotations = [];
  }

  setAnnotationsVisible(visible: boolean): void {
    this.annotationsVisible = visible;
  }

  setView(centerX: number, centerY: number, zoom: number): void {
    this.view.centerX = centerX;
    this.view.centerY = centerY;
    this.view.zoom = zoom;
  }

  getView(): ViewState {
    return { ...this.view };
  }

  resetView(): void {
    this.view.centerX = 0.5;
    this.view.centerY = 0.5;
    this.view.zoom = 1;
  }

  onHover(callback: (e: HoverEvent) => void): () => void {
    this.hoverCallbacks.push(callback);
    return () => {
      const idx = this.hoverCallbacks.indexOf(callback);
      if (idx >= 0) this.hoverCallbacks.splice(idx, 1);
    };
  }

  onClick(callback: (e: ClickEvent) => void): () => void {
    this.clickCallbacks.push(callback);
    return () => {
      const idx = this.clickCallbacks.indexOf(callback);
      if (idx >= 0) this.clickCallbacks.splice(idx, 1);
    };
  }

  async loadCoastlines(geojsonUrl: string): Promise<void> {
    try {
      const resp = await fetch(geojsonUrl);
      const geo = await resp.json();
      this.parseGeoJSON(geo);
    } catch (e) {
      console.warn('Failed to load coastlines:', e);
    }
  }

  private parseGeoJSON(geojson: any): void {
    const segs: number[][] = [];

    const processRing = (ring: [number, number][]) => {
      for (let i = 0; i < ring.length - 1; i++) {
        const [lon1, lat1] = ring[i];
        const [lon2, lat2] = ring[i + 1];
        if (Math.abs(lon2 - lon1) > 180 || Math.abs(lat1) > 85 || Math.abs(lat2) > 85) continue;
        segs.push([mercatorX(lon1), mercatorY(lat1), mercatorX(lon2), mercatorY(lat2)]);
      }
    };

    const proc = (coords: any, type: string) => {
      if (type === 'Polygon') coords.forEach((r: any) => processRing(r));
      else if (type === 'MultiPolygon') coords.forEach((p: any) => p.forEach((r: any) => processRing(r)));
    };

    if (geojson.type === 'FeatureCollection') {
      geojson.features.forEach((f: any) => f.geometry && proc(f.geometry.coordinates, f.geometry.type));
    }

    this.coastlinesX = new Float32Array(segs.length * 2);
    this.coastlinesY = new Float32Array(segs.length * 2);
    segs.forEach((s, i) => {
      this.coastlinesX[i * 2] = s[0];
      this.coastlinesX[i * 2 + 1] = s[2];
      this.coastlinesY[i * 2] = s[1];
      this.coastlinesY[i * 2 + 1] = s[3];
    });
  }

  async exportPng(options: ExportOptions = {}): Promise<Blob> {
    const scale = options.scale ?? 2;
    const includeTitle = options.includeTitle ?? true;
    const includeAxes = options.includeAxes ?? true;
    const includeAnnotations = options.includeAnnotations ?? true;

    const plotWidth = this.options.width * scale;
    const plotHeight = this.options.height * scale;
    const margin = { top: 50 * scale, right: 30 * scale, bottom: 60 * scale, left: 80 * scale };
    const totalWidth = plotWidth + margin.left + margin.right;
    const totalHeight = plotHeight + margin.top + margin.bottom;

    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = totalWidth;
    exportCanvas.height = totalHeight;
    const ctx = exportCanvas.getContext('2d')!;

    ctx.fillStyle = options.backgroundColor ?? '#ffffff';
    ctx.fillRect(0, 0, totalWidth, totalHeight);

    // Title
    if (includeTitle && this.options.title) {
      ctx.fillStyle = '#1f2937';
      ctx.font = `bold ${18 * scale}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(this.options.title, totalWidth / 2, 30 * scale);
    }

    // Render plot to temp canvas
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = plotWidth;
    tempCanvas.height = plotHeight;
    const tempGL = tempCanvas.getContext('webgl', { alpha: false, antialias: true, preserveDrawingBuffer: true })!;

    const tempState: GLState = {
      gl: tempGL,
      pointProgram: this.createProgram(tempGL, POINT_VERTEX_SHADER, POINT_FRAGMENT_SHADER),
      lineProgram: this.createProgram(tempGL, LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER),
      positionBuffer: tempGL.createBuffer()!,
      colorBuffer: tempGL.createBuffer()!,
      lineBuffer: tempGL.createBuffer()!,
      coastlineBuffer: tempGL.createBuffer()!,
    };

    tempGL.enable(tempGL.BLEND);
    tempGL.blendFunc(tempGL.SRC_ALPHA, tempGL.ONE_MINUS_SRC_ALPHA);
    tempGL.viewport(0, 0, plotWidth, plotHeight);

    // Copy colors
    tempGL.bindBuffer(tempGL.ARRAY_BUFFER, tempState.colorBuffer);
    tempGL.bufferData(tempGL.ARRAY_BUFFER, this.pointColors, tempGL.STATIC_DRAW);

    // Render with temp state
    const origWidth = this.width;
    const origHeight = this.height;
    const origDpr = this.dpr;
    const origState = this.glState;

    this.width = plotWidth;
    this.height = plotHeight;
    this.dpr = scale;
    this.glState = tempState;

    // Render coastlines and shapes manually
    tempGL.clearColor(0.98, 0.98, 0.98, 1.0);
    tempGL.clear(tempGL.COLOR_BUFFER_BIT);

    if (this.options.coastlines && this.coastlinesX.length > 0) {
      const coastPos = this.projectCoastlines();
      tempGL.useProgram(tempState.lineProgram);
      tempGL.uniform2f(tempGL.getUniformLocation(tempState.lineProgram, 'u_resolution'), plotWidth, plotHeight);
      tempGL.bindBuffer(tempGL.ARRAY_BUFFER, tempState.coastlineBuffer);
      tempGL.bufferData(tempGL.ARRAY_BUFFER, coastPos, tempGL.DYNAMIC_DRAW);
      tempGL.uniform4f(tempGL.getUniformLocation(tempState.lineProgram, 'u_color'), 0.7, 0.7, 0.7, 1.0);
      const aLine = tempGL.getAttribLocation(tempState.lineProgram, 'a_position');
      tempGL.enableVertexAttribArray(aLine);
      tempGL.vertexAttribPointer(aLine, 2, tempGL.FLOAT, false, 0, 0);
      tempGL.drawArrays(tempGL.LINES, 0, coastPos.length / 2);
    }

    if (includeAnnotations && this.annotationsVisible) {
      this.renderAnnotationShapes();
    }

    if (this.points.length > 0) {
      const ptPos = this.projectPoints();
      tempGL.useProgram(tempState.pointProgram);
      tempGL.uniform2f(tempGL.getUniformLocation(tempState.pointProgram, 'u_resolution'), plotWidth, plotHeight);
      tempGL.uniform1f(tempGL.getUniformLocation(tempState.pointProgram, 'u_pointSize'), 4 * scale);

      tempGL.bindBuffer(tempGL.ARRAY_BUFFER, tempState.positionBuffer);
      tempGL.bufferData(tempGL.ARRAY_BUFFER, ptPos, tempGL.DYNAMIC_DRAW);
      const aPos = tempGL.getAttribLocation(tempState.pointProgram, 'a_position');
      tempGL.enableVertexAttribArray(aPos);
      tempGL.vertexAttribPointer(aPos, 2, tempGL.FLOAT, false, 0, 0);

      tempGL.bindBuffer(tempGL.ARRAY_BUFFER, tempState.colorBuffer);
      const aCol = tempGL.getAttribLocation(tempState.pointProgram, 'a_color');
      tempGL.enableVertexAttribArray(aCol);
      tempGL.vertexAttribPointer(aCol, 4, tempGL.FLOAT, false, 0, 0);

      tempGL.drawArrays(tempGL.POINTS, 0, this.points.length);
    }

    // Restore
    this.width = origWidth;
    this.height = origHeight;
    this.dpr = origDpr;
    this.glState = origState;

    ctx.drawImage(tempCanvas, margin.left, margin.top);

    // Border
    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = scale;
    ctx.strokeRect(margin.left, margin.top, plotWidth, plotHeight);

    // Text annotations on export
    if (includeAnnotations && this.annotationsVisible) {
      ctx.font = `${11 * scale}px sans-serif`;
      for (const { annotation: ann } of this.annotations) {
        if (ann.type === 'text') {
          const pos = this.geoToScreen(ann.lat, ann.lon);
          const x = margin.left + (pos.x / origDpr) * scale;
          const y = margin.top + (pos.y / origDpr) * scale;
          ctx.fillStyle = ann.backgroundColor ?? 'rgba(220, 38, 38, 0.9)';
          const tw = ctx.measureText(ann.text).width;
          ctx.fillRect(x - tw / 2 - 4 * scale, y - 16 * scale, tw + 8 * scale, 14 * scale);
          ctx.fillStyle = ann.color ?? '#fff';
          ctx.textAlign = 'center';
          ctx.fillText(ann.text, x, y - 6 * scale);
        }
      }
    }

    // Axes
    if (includeAxes) {
      const viewScale = Math.min(origWidth, origHeight) * this.view.zoom;
      const ox = origWidth / 2 - this.view.centerX * viewScale;
      const oy = origHeight / 2 - this.view.centerY * viewScale;

      let xMin: number, xMax: number, yMin: number, yMax: number;
      if (this.options.projection === 'mercator') {
        xMin = inverseMercatorX(-ox / viewScale);
        xMax = inverseMercatorX((origWidth - ox) / viewScale);
        yMax = inverseMercatorY(-oy / viewScale);
        yMin = inverseMercatorY((origHeight - oy) / viewScale);
      } else {
        xMin = -ox / viewScale * 360 - 180;
        xMax = (origWidth - ox) / viewScale * 360 - 180;
        yMax = 90 - (-oy / viewScale) * 180;
        yMin = 90 - ((origHeight - oy) / viewScale) * 180;
      }

      ctx.fillStyle = '#6b7280';
      ctx.font = `${11 * scale}px monospace`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const val = yMax - (yMax - yMin) * (i / 4);
        const y = margin.top + (i / 4) * plotHeight;
        ctx.fillText(this.options.projection === 'mercator' ? `${val.toFixed(0)}°` : val.toFixed(1), margin.left - 8 * scale, y);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (let i = 0; i <= 4; i++) {
        const val = xMin + (xMax - xMin) * (i / 4);
        const x = margin.left + (i / 4) * plotWidth;
        ctx.fillText(this.options.projection === 'mercator' ? `${val.toFixed(0)}°` : val.toFixed(1), x, margin.top + plotHeight + 8 * scale);
      }

      // Axis labels
      ctx.fillStyle = '#374151';
      ctx.font = `${13 * scale}px sans-serif`;
      ctx.fillText(this.options.xLabel, margin.left + plotWidth / 2, margin.top + plotHeight + 35 * scale);

      ctx.save();
      ctx.translate(20 * scale, margin.top + plotHeight / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.fillText(this.options.yLabel, 0, 0);
      ctx.restore();
    }

    return new Promise((resolve) => {
      exportCanvas.toBlob((blob) => resolve(blob!), 'image/png');
    });
  }

  getPoints(): DataPoint[] {
    return this.points;
  }

  getPointCount(): number {
    return this.points.length;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.animationId !== null) {
      cancelAnimationFrame(this.animationId);
    }
    this.wrapper.remove();
  }
}
