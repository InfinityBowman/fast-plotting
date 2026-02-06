# WebGL Rendering Strategy

## Overview

This document details the WebGL implementation approach for rendering 100k+ scatter plot points with pan/zoom, multiple layers, and interactive filtering.

---

## 1. WebGL Architecture

### Layer System

The visualization consists of multiple rendering layers:

```
┌─────────────────────────────────────────────────────────────┐
│                    Rendering Order                          │
├─────────────────────────────────────────────────────────────┤
│  4. UI Overlay (HTML/CSS)     - Tooltips, controls         │
│  3. Selection Layer (WebGL)   - Highlighted points         │
│  2. Point Layer (WebGL)       - Scatter plot data          │
│  1. Map Layer (WebGL)         - World boundaries           │
│  0. Background               - Ocean color                  │
└─────────────────────────────────────────────────────────────┘
```

### Single Canvas vs Multiple Canvases

**Single canvas approach** (recommended):
- One WebGL context for all layers
- Render layers in order using depth buffer or manual ordering
- Avoids context limit issues
- Better compositing performance

### Render Loop

```javascript
function render() {
  gl.clear(gl.COLOR_BUFFER_BIT);

  // Layer 1: Map boundaries
  renderMapLayer();

  // Layer 2: Data points
  renderPointLayer();

  // Layer 3: Selection highlights
  if (hasSelection) {
    renderSelectionLayer();
  }

  requestAnimationFrame(render);
}
```

---

## 2. Point Rendering

### Vertex Shader

The vertex shader positions points and applies the view transform:

```glsl
#version 100
precision highp float;

// Attributes (per-point data)
attribute vec2 a_position;     // Projected x, y
attribute vec4 a_color;        // RGBA (0-255 packed to 0-1)
attribute float a_size;        // Point radius in pixels
attribute float a_visible;     // Filter visibility flag

// Uniforms (global state)
uniform mat3 u_transform;      // Pan/zoom matrix
uniform vec2 u_resolution;     // Canvas size

// Varyings (passed to fragment shader)
varying vec4 v_color;
varying float v_visible;

void main() {
  // Apply pan/zoom transform
  vec3 transformed = u_transform * vec3(a_position, 1.0);

  // Convert to clip space (-1 to 1)
  vec2 clipSpace = (transformed.xy / u_resolution) * 2.0 - 1.0;
  clipSpace.y *= -1.0;  // Flip Y for screen coordinates

  // Handle visibility
  if (a_visible < 0.5) {
    // Move off-screen if filtered out
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    gl_PointSize = 0.0;
  } else {
    gl_Position = vec4(clipSpace, 0.0, 1.0);
    gl_PointSize = a_size;
  }

  v_color = a_color;
  v_visible = a_visible;
}
```

### Fragment Shader

The fragment shader renders circular points with anti-aliasing:

```glsl
#version 100
precision highp float;

varying vec4 v_color;
varying float v_visible;

void main() {
  if (v_visible < 0.5) {
    discard;
  }

  // gl_PointCoord is (0,0) to (1,1) within the point
  vec2 coord = gl_PointCoord - vec2(0.5);
  float dist = length(coord);

  // Circle with anti-aliased edge
  float radius = 0.5;
  float edge = 0.02;  // Anti-alias width

  float alpha = 1.0 - smoothstep(radius - edge, radius, dist);

  if (alpha < 0.01) {
    discard;
  }

  gl_FragColor = vec4(v_color.rgb, v_color.a * alpha);
}
```

### Point Size Considerations

WebGL `gl_PointSize` has hardware limits:

```javascript
const pointSizeRange = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
// Typically [1, 255] on desktop, [1, 64] on mobile
```

**Fallback for large points**: Render as instanced quads instead of GL_POINTS.

---

## 3. Transform System

### Pan/Zoom Matrix

Use a 3x3 affine transformation matrix:

```
┌               ┐   ┌                        ┐
│ scale    0  tx│   │ zoom    0    panX     │
│   0   scale ty│ = │   0   zoom   panY     │
│   0      0   1│   │   0     0      1      │
└               ┘   └                        ┘
```

### Transform State

```javascript
const viewState = {
  scale: 1.0,      // Zoom level
  translateX: 0,   // Pan offset X
  translateY: 0,   // Pan offset Y
};

function getTransformMatrix() {
  return [
    viewState.scale, 0, 0,
    0, viewState.scale, 0,
    viewState.translateX, viewState.translateY, 1
  ];
}
```

### GPU Transform Update

On pan/zoom, only update the uniform (no buffer upload):

```javascript
function onPanZoom() {
  const matrix = getTransformMatrix();
  gl.uniformMatrix3fv(u_transform, false, matrix);
  // No need to re-upload point data!
}
```

This is why WebGL achieves 60 FPS pan/zoom with millions of points.

---

## 4. Buffer Management

### Buffer Structure

```javascript
const buffers = {
  position: null,   // Float32Array[N * 2] → ARRAY_BUFFER
  color: null,      // Uint8Array[N * 4] → ARRAY_BUFFER
  size: null,       // Float32Array[N] → ARRAY_BUFFER
  visible: null,    // Float32Array[N] → ARRAY_BUFFER
};
```

### Buffer Creation

```javascript
function createBuffer(data, usage = gl.STATIC_DRAW) {
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, usage);
  return buffer;
}

// Initial setup
buffers.position = createBuffer(positionData, gl.STATIC_DRAW);
buffers.color = createBuffer(colorData, gl.DYNAMIC_DRAW);    // May change
buffers.visible = createBuffer(visibleData, gl.DYNAMIC_DRAW); // Filters
```

### Buffer Updates

Use `bufferSubData` for partial updates:

```javascript
function updateVisibility(visibleArray) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.visible);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, visibleArray);
}
```

### Usage Hints

| Buffer | Update Frequency | Usage Hint |
|--------|------------------|------------|
| position | Never (after projection) | STATIC_DRAW |
| color | On color scheme change | DYNAMIC_DRAW |
| size | Rarely | STATIC_DRAW |
| visible | On filter change | DYNAMIC_DRAW |

---

## 5. Render Optimization

### Draw Call Batching

**Single draw call for all points**:

```javascript
gl.drawArrays(gl.POINTS, 0, pointCount);
```

This draws all 100k+ points in one GPU operation.

### State Minimization

Minimize GL state changes within render loop:

```javascript
// GOOD: Set state once
gl.useProgram(pointProgram);
gl.enable(gl.BLEND);
gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

// Bind all buffers
gl.bindBuffer(gl.ARRAY_BUFFER, buffers.position);
gl.vertexAttribPointer(a_position, 2, gl.FLOAT, false, 0, 0);
gl.enableVertexAttribArray(a_position);
// ... other attributes

// Single draw
gl.drawArrays(gl.POINTS, 0, N);
```

### Depth Testing

For overlapping points:
- **Option A**: Disable depth test, rely on draw order (newer points on top)
- **Option B**: Enable depth test with point z from data (e.g., time)

```javascript
// Option A (simpler)
gl.disable(gl.DEPTH_TEST);

// Option B (time-ordered depth)
attribute float a_time;
gl_Position = vec4(clipSpace, a_time / maxTime, 1.0);
```

### Overdraw Reduction

With 100k+ points, many pixels are drawn multiple times. Strategies:

1. **Sort by depth**: Draw back-to-front with alpha blending
2. **Increase point spacing**: LOD at zoom-out levels
3. **Opacity reduction**: Lower alpha when zoomed out

---

## 6. Shader Programs

### Program Structure

```
Programs:
├── pointProgram     - Renders data points
├── lineProgram      - Renders map boundaries
├── selectionProgram - Renders selection highlights
└── (future) heatmapProgram
```

### Shader Compilation

```javascript
function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error(gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl, vertexSource, fragmentSource) {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);

  const program = gl.createProgram();
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(program));
    return null;
  }
  return program;
}
```

### Uniform Locations

Cache uniform locations at startup:

```javascript
const uniforms = {
  transform: gl.getUniformLocation(program, 'u_transform'),
  resolution: gl.getUniformLocation(program, 'u_resolution'),
};

// Usage
gl.uniformMatrix3fv(uniforms.transform, false, matrix);
gl.uniform2f(uniforms.resolution, canvas.width, canvas.height);
```

---

## 7. Selection and Highlighting

### Selection Rendering

Selected points rendered with:
- Larger size
- Outline/halo effect
- Higher opacity

```glsl
// Selection fragment shader
void main() {
  vec2 coord = gl_PointCoord - vec2(0.5);
  float dist = length(coord);

  // Outer ring (halo)
  float haloOuter = 0.5;
  float haloInner = 0.35;
  float halo = smoothstep(haloInner, haloOuter, dist) *
               (1.0 - smoothstep(haloOuter - 0.02, haloOuter, dist));

  // Inner circle
  float inner = 1.0 - smoothstep(0.3, 0.32, dist);

  vec3 color = mix(v_color.rgb, vec3(1.0), halo * 0.5);
  float alpha = max(inner, halo * 0.7);

  gl_FragColor = vec4(color, alpha);
}
```

### Hover Detection

Use quadtree for O(log N) hit testing:

```javascript
canvas.addEventListener('mousemove', (e) => {
  const rect = canvas.getBoundingClientRect();
  const screenX = e.clientX - rect.left;
  const screenY = e.clientY - rect.top;

  // Transform screen to data coordinates
  const [dataX, dataY] = screenToData(screenX, screenY);

  // Query quadtree
  const hoveredIndex = quadtree.find(dataX, dataY, searchRadius);

  if (hoveredIndex !== currentHover) {
    currentHover = hoveredIndex;
    updateHoverDisplay(hoveredIndex);
  }
});
```

---

## 8. Blending and Transparency

### Alpha Blending Setup

```javascript
gl.enable(gl.BLEND);
gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
```

### Density-Dependent Opacity

When zoomed out, reduce opacity to prevent oversaturation:

```javascript
const baseOpacity = 0.8;
const densityFactor = Math.min(1.0, 1000 / visiblePointCount);
const opacity = baseOpacity * densityFactor;

gl.uniform1f(u_opacity, opacity);
```

Or in shader:
```glsl
uniform float u_opacity;
gl_FragColor = vec4(v_color.rgb, v_color.a * alpha * u_opacity);
```

---

## 9. High-DPI Support

### Device Pixel Ratio

```javascript
function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const displayWidth = canvas.clientWidth;
  const displayHeight = canvas.clientHeight;

  canvas.width = displayWidth * dpr;
  canvas.height = displayHeight * dpr;

  gl.viewport(0, 0, canvas.width, canvas.height);
}
```

### Point Size Scaling

```javascript
const dpr = window.devicePixelRatio || 1;
const basePointSize = 6;
const scaledPointSize = basePointSize * dpr;
```

---

## 10. Performance Monitoring

### Frame Time Measurement

```javascript
let lastFrameTime = performance.now();
let frameCount = 0;
let fps = 0;

function render() {
  const now = performance.now();
  frameCount++;

  if (now - lastFrameTime >= 1000) {
    fps = frameCount;
    frameCount = 0;
    lastFrameTime = now;
    console.log(`FPS: ${fps}`);
  }

  // ... render
  requestAnimationFrame(render);
}
```

### GPU Memory Query (WebGL 2)

```javascript
if (gl instanceof WebGL2RenderingContext) {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  if (ext) {
    console.log('GPU:', gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
  }
}
```

---

## 11. Fallback Strategies

### WebGL Not Available

```javascript
function initRenderer(canvas) {
  const gl = canvas.getContext('webgl') ||
             canvas.getContext('experimental-webgl');

  if (!gl) {
    console.warn('WebGL not available, falling back to Canvas 2D');
    return new Canvas2DRenderer(canvas);
  }

  return new WebGLRenderer(canvas, gl);
}
```

### Performance Degradation

If FPS drops below threshold:

1. Reduce point size
2. Increase filtering (show fewer points)
3. Disable anti-aliasing
4. Reduce canvas resolution

```javascript
function adaptQuality(fps) {
  if (fps < 30) {
    config.pointSize = Math.max(1, config.pointSize - 1);
    config.antiAlias = false;
  } else if (fps > 55 && config.pointSize < 6) {
    config.pointSize++;
  }
}
```

---

## 12. Summary

### Rendering Pipeline

```
Data (Typed Arrays)
        ↓
CPU: Apply filters → visibility mask
        ↓
GPU Buffer Upload (position, color, visibility)
        ↓
Vertex Shader: Transform + visibility check
        ↓
Fragment Shader: Circle rendering + anti-aliasing
        ↓
Framebuffer → Screen
```

### Key Performance Principles

1. **One draw call**: `gl.drawArrays(gl.POINTS, 0, N)` for all points
2. **GPU transforms**: Pan/zoom via uniform, not buffer re-upload
3. **Visibility in shader**: Filter via attribute, avoid removing points from buffer
4. **Batch state changes**: Set GL state once per frame
5. **Cache locations**: Store uniform/attribute locations at init

### Expected Performance

| Points | Init Time | Render Time | Memory |
|--------|-----------|-------------|--------|
| 10k | 20ms | 0.5ms | 0.4 MB |
| 100k | 100ms | 2ms | 4 MB |
| 500k | 300ms | 8ms | 20 MB |
| 1M | 500ms | 15ms | 40 MB |

All achieving 60 FPS during pan/zoom.
