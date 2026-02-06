# Performance Optimization Techniques

## Overview

This document catalogs specific optimization techniques for achieving 60 FPS with 100k+ points, covering data loading, rendering, and interaction performance.

---

## 1. Data Loading Optimizations

### Streaming Parse

For large files, stream-parse instead of loading entire file:

```javascript
async function streamLoadCSV(url, onBatch) {
  const response = await fetch(url);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  let headers = null;
  const batchSize = 10000;
  let batch = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();  // Keep incomplete line

    for (const line of lines) {
      if (!headers) {
        headers = line.split(',');
        continue;
      }

      const values = line.split(',');
      batch.push(parseRow(headers, values));

      if (batch.length >= batchSize) {
        await onBatch(batch);
        batch = [];
      }
    }
  }

  if (batch.length > 0) {
    await onBatch(batch);
  }
}
```

### NDJSON Format

Prefer newline-delimited JSON over standard JSON:

```javascript
// Standard JSON: must parse entire file before processing
const data = JSON.parse(fileContent);  // Blocks until complete

// NDJSON: parse line by line
for await (const line of readLines(response.body)) {
  const point = JSON.parse(line);
  processPoint(point);
  // Can render partial data while loading continues
}
```

### Binary Format

For maximum load performance, use binary format:

```javascript
// Custom binary format: 24 bytes per point
// [lat: f32, lon: f32, time: f32, heading: f32, pitch: f32, roll: f32]

async function loadBinary(url) {
  const response = await fetch(url);
  const buffer = await response.arrayBuffer();

  const floats = new Float32Array(buffer);
  const pointCount = floats.length / 6;

  const positions = new Float32Array(pointCount * 2);
  const times = new Float32Array(pointCount);
  const headings = new Float32Array(pointCount);
  const pitches = new Float32Array(pointCount);
  const rolls = new Float32Array(pointCount);

  for (let i = 0; i < pointCount; i++) {
    const offset = i * 6;
    positions[i * 2] = floats[offset];      // lat
    positions[i * 2 + 1] = floats[offset + 1]; // lon
    times[i] = floats[offset + 2];
    headings[i] = floats[offset + 3];
    pitches[i] = floats[offset + 4];
    rolls[i] = floats[offset + 5];
  }

  return { positions, times, headings, pitches, rolls };
}
```

**Performance comparison (100k points):**
| Format | File Size | Parse Time |
|--------|-----------|------------|
| JSON | 12 MB | 800ms |
| CSV | 8 MB | 400ms |
| NDJSON | 8 MB | 200ms |
| Binary | 2.4 MB | 20ms |

---

## 2. Memory Optimizations

### Typed Array Selection

Choose smallest sufficient type:

| Data | Type | Bytes | Range |
|------|------|-------|-------|
| Lat/Lon | Float32Array | 4 | ±3.4e38 (sufficient) |
| Time | Float32Array | 4 | Unix timestamp |
| Heading/Pitch/Roll | Float32Array | 4 | Degrees |
| Color | Uint8Array | 1 per channel | 0-255 |
| Visibility | Uint8Array | 1 | 0 or 1 |
| Indices | Uint32Array | 4 | Up to 4B points |

**Avoid Float64Array** unless precision required—doubles memory.

### Object Pooling

Reuse objects instead of creating new ones:

```javascript
// BAD: Creates garbage
function processPoints(data) {
  return data.map(p => ({
    x: project(p.lon),
    y: project(p.lat),
  }));
}

// GOOD: Reuse typed arrays
const projected = new Float32Array(N * 2);
function processPoints(lats, lons) {
  for (let i = 0; i < N; i++) {
    projected[i * 2] = project(lons[i]);
    projected[i * 2 + 1] = project(lats[i]);
  }
  return projected;
}
```

### ArrayBuffer Sharing

Share underlying buffer for related views:

```javascript
// Single allocation for all point data
const buffer = new ArrayBuffer(N * 24);  // 6 floats per point

// Views into same buffer
const positions = new Float32Array(buffer, 0, N * 2);
const times = new Float32Array(buffer, N * 8, N);
const headings = new Float32Array(buffer, N * 12, N);
// etc.
```

---

## 3. GPU Buffer Optimizations

### Buffer Usage Hints

```javascript
// Data that never changes
gl.bufferData(gl.ARRAY_BUFFER, positionData, gl.STATIC_DRAW);

// Data that changes occasionally
gl.bufferData(gl.ARRAY_BUFFER, colorData, gl.DYNAMIC_DRAW);

// Data that changes every frame
gl.bufferData(gl.ARRAY_BUFFER, tempData, gl.STREAM_DRAW);
```

### Partial Buffer Updates

Update only changed portions:

```javascript
// SLOW: Re-upload entire buffer
gl.bufferData(gl.ARRAY_BUFFER, allData, gl.DYNAMIC_DRAW);

// FAST: Update only changed range
gl.bufferSubData(gl.ARRAY_BUFFER, byteOffset, changedData);
```

### Buffer Orphaning

When updating large portions, orphan old buffer:

```javascript
// Orphan buffer (allows GPU to optimize)
gl.bufferData(gl.ARRAY_BUFFER, sameSize, gl.DYNAMIC_DRAW);

// Then fill with new data
gl.bufferSubData(gl.ARRAY_BUFFER, 0, newData);
```

### Vertex Array Objects (WebGL 2)

Reduce state setup overhead:

```javascript
// WebGL 2
const vao = gl.createVertexArray();
gl.bindVertexArray(vao);

// Set up all vertex attributes once
setupVertexAttributes();

// Later, restore all state with single call
gl.bindVertexArray(vao);
gl.drawArrays(gl.POINTS, 0, N);
```

---

## 4. Rendering Optimizations

### Minimize State Changes

```javascript
// BAD: State changes interleaved
for (const layer of layers) {
  gl.useProgram(layer.program);
  gl.bindBuffer(...);
  gl.drawArrays(...);
}

// GOOD: Batch by state
// First: all operations with programA
gl.useProgram(programA);
for (const layer of layersUsingA) {
  gl.bindBuffer(...);
  gl.drawArrays(...);
}
// Then: all operations with programB
gl.useProgram(programB);
// ...
```

### Single Draw Call

```javascript
// BAD: Draw each point separately
for (let i = 0; i < N; i++) {
  gl.drawArrays(gl.POINTS, i, 1);  // N draw calls!
}

// GOOD: Draw all at once
gl.drawArrays(gl.POINTS, 0, N);  // 1 draw call
```

### Instanced Rendering (for varied geometry)

If points have complex geometry (not just `gl.POINTS`):

```javascript
// WebGL 2 instancing
const ext = gl.getExtension('ANGLE_instanced_arrays');

// Per-instance data
gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
gl.vertexAttribPointer(a_instancePosition, 2, gl.FLOAT, false, 0, 0);
ext.vertexAttribDivisorANGLE(a_instancePosition, 1);  // Once per instance

// Draw all instances
ext.drawArraysInstancedANGLE(gl.TRIANGLES, 0, 6, N);  // N instances of 6 vertices
```

### Frustum Culling

Skip off-screen points at CPU level when buffer is very large:

```javascript
// Only relevant if re-uploading buffers frequently
function cullToViewport(points, viewport) {
  const visible = [];
  for (let i = 0; i < points.length; i++) {
    const x = points[i * 2];
    const y = points[i * 2 + 1];
    if (x >= viewport.minX && x <= viewport.maxX &&
        y >= viewport.minY && y <= viewport.maxY) {
      visible.push(i);
    }
  }
  return visible;
}
```

**Note**: With shader-based visibility, GPU culling is often faster.

---

## 5. Interaction Optimizations

### Throttled Event Handlers

```javascript
// Throttle to animation frame
let pendingMove = null;

canvas.addEventListener('mousemove', (e) => {
  pendingMove = e;
});

function animate() {
  if (pendingMove) {
    handleMouseMove(pendingMove);
    pendingMove = null;
  }
  requestAnimationFrame(animate);
}
```

### Spatial Query Optimization

```javascript
// Use quadtree radius appropriate to zoom level
const searchRadius = 10 / viewState.zoom;  // Constant screen pixels

// Early exit for quadtree traversal
quadtree.visit((node, x0, y0, x1, y1) => {
  // Skip entire quadrant if outside search area
  const tooFar =
    x0 > queryX + searchRadius ||
    x1 < queryX - searchRadius ||
    y0 > queryY + searchRadius ||
    y1 < queryY - searchRadius;
  return tooFar;
});
```

### Debounced Expensive Operations

```javascript
function debounce(fn, delay) {
  let timeout;
  return (...args) => {
    clearTimeout(timeout);
    timeout = setTimeout(() => fn(...args), delay);
  };
}

const debouncedFilter = debounce(applyFilters, 50);
const debouncedReproject = debounce(reprojectAll, 100);
```

---

## 6. Shader Optimizations

### Avoid Conditionals in Fragment Shader

```glsl
// BAD: Branch in fragment shader (executed per pixel)
void main() {
  if (u_mode == 1) {
    gl_FragColor = colorA;
  } else {
    gl_FragColor = colorB;
  }
}

// GOOD: Use mix() instead
void main() {
  gl_FragColor = mix(colorB, colorA, float(u_mode));
}
```

### Precision Qualifiers

```glsl
// Use minimum precision needed
precision mediump float;  // Sufficient for most operations

// Use highp only when needed
uniform highp float u_time;  // Large timestamp values
```

### Precompute in Vertex Shader

```glsl
// Move work from fragment to vertex shader
// (fragment runs once per pixel; vertex once per point)

// Vertex shader
varying vec4 v_precomputed;
void main() {
  v_precomputed = expensiveCalculation(a_data);
  // ...
}

// Fragment shader
void main() {
  gl_FragColor = v_precomputed * simple_operation;
}
```

### Discard Early

```glsl
void main() {
  // Discard invisible points immediately
  if (v_visible < 0.5) {
    discard;
  }

  // ... expensive fragment operations
}
```

---

## 7. Web Worker Optimizations

### Transferable Objects

```javascript
// Zero-copy transfer
const positions = new Float32Array(N * 2);
worker.postMessage({ positions }, [positions.buffer]);
// positions is now "neutered" (unusable) in main thread

// Worker receives full ownership without copy
```

### Chunked Processing

```javascript
// In worker: process in chunks to allow interruption
function processInChunks(data, chunkSize = 10000) {
  let processed = 0;

  function processChunk() {
    const end = Math.min(processed + chunkSize, data.length);

    for (let i = processed; i < end; i++) {
      // ... process item
    }

    processed = end;

    if (processed < data.length) {
      // Yield to allow message handling
      setTimeout(processChunk, 0);
    } else {
      self.postMessage({ type: 'COMPLETE', result });
    }
  }

  processChunk();
}
```

### Shared Workers (for multiple tabs)

```javascript
// Share spatial index across tabs
const sharedWorker = new SharedWorker('spatial-index.js');
sharedWorker.port.postMessage({ type: 'QUERY', bounds });
```

---

## 8. Level of Detail (LOD)

### Zoom-Based Point Reduction

```javascript
function getPointBudget(zoom) {
  // More points at higher zoom
  const baseBudget = 10000;
  const maxBudget = 500000;
  return Math.min(maxBudget, baseBudget * Math.pow(2, zoom));
}

function samplePoints(allPoints, budget) {
  if (allPoints.length <= budget) {
    return allPoints;
  }

  // Uniform sampling
  const step = allPoints.length / budget;
  const sampled = [];
  for (let i = 0; i < budget; i++) {
    sampled.push(allPoints[Math.floor(i * step)]);
  }
  return sampled;
}
```

### Density-Based Aggregation

```javascript
// At low zoom, show clusters instead of individual points
function clusterPoints(points, cellSize) {
  const grid = new Map();

  for (let i = 0; i < points.length; i++) {
    const x = Math.floor(points[i * 2] / cellSize);
    const y = Math.floor(points[i * 2 + 1] / cellSize);
    const key = `${x},${y}`;

    if (!grid.has(key)) {
      grid.set(key, { count: 0, sumX: 0, sumY: 0 });
    }
    const cell = grid.get(key);
    cell.count++;
    cell.sumX += points[i * 2];
    cell.sumY += points[i * 2 + 1];
  }

  // Return cluster centroids
  const clusters = [];
  for (const cell of grid.values()) {
    clusters.push(cell.sumX / cell.count, cell.sumY / cell.count);
  }
  return new Float32Array(clusters);
}
```

### Progressive Rendering

```javascript
// Render in waves: coarse → fine
function progressiveRender(points) {
  const levels = [1000, 10000, 50000, points.length];

  let currentLevel = 0;

  function renderLevel() {
    const count = levels[currentLevel];
    renderPoints(points.slice(0, count));

    currentLevel++;
    if (currentLevel < levels.length) {
      requestIdleCallback(renderLevel);
    }
  }

  renderLevel();
}
```

---

## 9. Browser-Specific Optimizations

### Chrome

- Use `OffscreenCanvas` in workers for parallel rendering
- Enable `desynchronized` context for lower latency:
  ```javascript
  canvas.getContext('webgl', { desynchronized: true });
  ```

### Firefox

- WebGL 2 well-supported; use VAOs
- `SharedArrayBuffer` enabled (with proper headers)

### Safari

- WebGL performance varies; test extensively
- May need fallback quality settings
- Use `powerPreference: 'high-performance'`:
  ```javascript
  canvas.getContext('webgl', { powerPreference: 'high-performance' });
  ```

### Mobile

- Reduce point budget significantly
- Use simpler shaders
- Lower canvas resolution:
  ```javascript
  const dpr = Math.min(window.devicePixelRatio, 2);
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  ```

---

## 10. Performance Monitoring

### Frame Time Tracking

```javascript
const frameTimes = [];
const maxFrames = 60;

function trackFrame() {
  const start = performance.now();

  render();

  const elapsed = performance.now() - start;
  frameTimes.push(elapsed);

  if (frameTimes.length > maxFrames) {
    frameTimes.shift();
  }
}

function getAverageFrameTime() {
  return frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
}

function getFPS() {
  return 1000 / getAverageFrameTime();
}
```

### GPU Timing (WebGL 2)

```javascript
const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
if (ext) {
  const query = gl.createQuery();
  gl.beginQuery(ext.TIME_ELAPSED_EXT, query);

  // ... render

  gl.endQuery(ext.TIME_ELAPSED_EXT);

  // Check result later
  setTimeout(() => {
    const available = gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE);
    if (available) {
      const elapsed = gl.getQueryParameter(query, gl.QUERY_RESULT);
      console.log(`GPU time: ${elapsed / 1e6}ms`);
    }
  }, 100);
}
```

### Performance Budget

```javascript
const perfBudget = {
  frameTime: 16,      // 60 FPS
  filterTime: 50,     // Interactive feel
  loadTime: 500,      // "Instant" perception
  memoryMB: 200,      // Reasonable tab usage
};

function checkBudget() {
  const violations = [];

  if (getAverageFrameTime() > perfBudget.frameTime) {
    violations.push('frame time');
  }

  // ... check other budgets

  return violations;
}
```

---

## 11. Optimization Checklist

### Data Loading
- [ ] Stream large files
- [ ] Use binary format if possible
- [ ] Parse in Web Worker
- [ ] Show progress during load

### Memory
- [ ] Use typed arrays throughout
- [ ] Choose smallest sufficient type
- [ ] Avoid object allocations in hot paths
- [ ] Clean up unused buffers

### GPU
- [ ] Single draw call for points
- [ ] Use STATIC_DRAW for unchanging data
- [ ] Use bufferSubData for partial updates
- [ ] Minimize shader conditionals

### Interaction
- [ ] Throttle mouse events to animation frame
- [ ] Use spatial index for hit testing
- [ ] Debounce expensive operations
- [ ] Provide immediate visual feedback

### Rendering
- [ ] Batch by GL state
- [ ] Implement LOD for zoom levels
- [ ] Use visibility culling
- [ ] Monitor frame rate

---

## 12. Performance Targets Summary

| Operation | Target | Technique |
|-----------|--------|-----------|
| Initial load (100k) | < 500ms | Binary format, streaming |
| Pan/zoom | 60 FPS | GPU transform |
| Filter apply | < 50ms | Typed array iteration |
| Hover query | < 5ms | Quadtree |
| Selection | < 100ms | Quadtree range query |
| Color update | < 100ms | GPU buffer update |
| Memory (100k) | < 20 MB | Typed arrays |
| Memory (500k) | < 100 MB | Typed arrays |
