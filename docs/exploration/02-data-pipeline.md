# Data Pipeline Architecture

## Overview

This document describes the data flow from raw input to rendered visualization, with focus on memory efficiency, filtering performance, and GPU compatibility.

---

## 1. Data Schema

### Input Data Format
Each data point contains:

| Field | Type | Range | Purpose |
|-------|------|-------|---------|
| `lat` | float | -90 to 90 | Latitude (degrees) |
| `lon` | float | -180 to 180 | Longitude (degrees) |
| `time` | number | Unix timestamp | Temporal dimension |
| `heading` | float | 0 to 360 | Direction (degrees) |
| `pitch` | float | -90 to 90 | Vertical angle |
| `roll` | float | -180 to 180 | Rotation angle |

### Expected Data Volume
- **Target**: 100,000 - 500,000 points
- **Stretch goal**: 1,000,000 points
- **Raw size per point**: ~48 bytes (6 × 8-byte floats)
- **Total raw size**: 4.8 - 48 MB

---

## 2. Memory Layout Strategy

### Why Typed Arrays?

JavaScript objects have significant overhead:
```javascript
// Object approach: ~150-200 bytes per point
const point = { lat: 45.0, lon: -122.0, time: 1706500000, ... };

// Typed array approach: 24 bytes per point (6 × 4-byte floats)
const data = new Float32Array(pointCount * 6);
```

**Memory savings**: 6-8x reduction

### Struct-of-Arrays vs Array-of-Structs

**Array of Structs (AoS)** - Interleaved:
```
[lat₀, lon₀, time₀, heading₀, pitch₀, roll₀, lat₁, lon₁, ...]
```

**Struct of Arrays (SoA)** - Separate buffers:
```
positions: [lat₀, lon₀, lat₁, lon₁, ...]
times:     [time₀, time₁, ...]
orientations: [heading₀, pitch₀, roll₀, heading₁, pitch₁, roll₁, ...]
```

**Recommendation**: **Struct of Arrays** for this use case because:
1. Position data uploads to GPU independently of other attributes
2. Filtering can operate on individual arrays
3. Better cache locality when iterating single field
4. Color mapping needs only time/heading; no need to load position

### Proposed Buffer Layout

```
┌─────────────────────────────────────────────────────────────┐
│                    Primary Buffers                          │
├─────────────────────────────────────────────────────────────┤
│ positions     Float32Array[N × 2]   lat, lon pairs          │
│ screenCoords  Float32Array[N × 2]   projected x, y pairs    │
│ times         Float32Array[N]       timestamps              │
│ headings      Float32Array[N]       heading values          │
│ pitches       Float32Array[N]       pitch values            │
│ rolls         Float32Array[N]       roll values             │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│                    Derived Buffers                          │
├─────────────────────────────────────────────────────────────┤
│ colors        Uint8Array[N × 4]     RGBA per point          │
│ sizes         Float32Array[N]       point radius            │
│ visible       Uint8Array[N]         filter mask (0/1)       │
│ selected      Uint8Array[N]         selection mask (0/1)    │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│                    Index Structures                         │
├─────────────────────────────────────────────────────────────┤
│ spatialIndex  Quadtree              for geographic queries  │
│ timeIndex     Sorted index array    for time range queries  │
└─────────────────────────────────────────────────────────────┘
```

### Memory Budget (100k points)

| Buffer | Calculation | Size |
|--------|-------------|------|
| positions | 100k × 2 × 4 | 800 KB |
| screenCoords | 100k × 2 × 4 | 800 KB |
| times | 100k × 4 | 400 KB |
| headings | 100k × 4 | 400 KB |
| pitches | 100k × 4 | 400 KB |
| rolls | 100k × 4 | 400 KB |
| colors | 100k × 4 | 400 KB |
| visible | 100k × 1 | 100 KB |
| **Total** | | **~3.7 MB** |

Plus spatial index overhead (~1-2 MB) = **~5-6 MB total**

This is well within browser memory limits.

---

## 3. Data Loading Pipeline

### Stage 1: Parse & Load

```
┌──────────┐     ┌──────────┐     ┌───────────────┐
│  Source  │ ──▶ │  Parser  │ ──▶ │ Typed Arrays  │
│  (JSON/  │     │          │     │               │
│   CSV)   │     │          │     │               │
└──────────┘     └──────────┘     └───────────────┘
```

**Streaming approach for large files**:
- Use Fetch API with `response.body.getReader()`
- Parse incrementally (NDJSON preferred over JSON)
- Populate typed arrays progressively
- Render partial data while loading continues

### Stage 2: Project Coordinates

```
┌───────────────┐     ┌─────────────┐     ┌───────────────┐
│   positions   │ ──▶ │  Projection │ ──▶ │ screenCoords  │
│   (lat/lon)   │     │  (d3-geo)   │     │   (x/y)       │
└───────────────┘     └─────────────┘     └───────────────┘
```

**Key insight**: Projection is expensive but only needed when:
- Initial load
- Projection type changes
- **NOT** on pan/zoom (handled by GPU transform)

### Stage 3: Build Spatial Index

```
┌───────────────┐     ┌────────────────┐
│ screenCoords  │ ──▶ │    Quadtree    │
└───────────────┘     │    (d3-quad-   │
                      │     tree)      │
                      └────────────────┘
```

**Offload to Web Worker**:
- Index construction is O(N log N)
- For 100k points: ~50-200ms
- Run in background to avoid UI blocking

### Stage 4: Initialize GPU Buffers

```
┌───────────────┐     ┌───────────────┐
│ screenCoords  │ ──▶ │  WebGL Vertex │
│ colors        │     │    Buffer     │
│ sizes         │     │               │
└───────────────┘     └───────────────┘
```

---

## 4. Spatial Indexing

### Why Quadtree?

For 2D geographic data, quadtrees provide:
- O(log N) point lookup
- Efficient range queries
- Natural fit for screen space

### D3 Quadtree Usage

```javascript
import { quadtree } from 'd3-quadtree';

// Build index from screen coordinates
const tree = quadtree()
  .x(i => screenCoords[i * 2])       // x accessor
  .y(i => screenCoords[i * 2 + 1])   // y accessor
  .addAll(Array.from({ length: N }, (_, i) => i));

// Range query (find points in rectangle)
const found = [];
tree.visit((node, x0, y0, x1, y1) => {
  if (!node.length) {
    // Leaf node - check point
    const i = node.data;
    const x = screenCoords[i * 2];
    const y = screenCoords[i * 2 + 1];
    if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
      found.push(i);
    }
  }
  // Return true to skip subtree if outside query bounds
  return x0 > maxX || x1 < minX || y0 > maxY || y1 < minY;
});
```

### Spatial Index Use Cases

| Operation | Without Index | With Index |
|-----------|---------------|------------|
| Find point at cursor | O(N) | O(log N) |
| Find points in view | O(N) | O(K + log N) |
| Brush selection | O(N) | O(K + log N) |

Where K = number of results

---

## 5. Filtering System

### Filter Types

1. **Range filters**: time, heading, pitch, roll within bounds
2. **Categorical filters**: (future) discrete values
3. **Spatial filters**: viewport culling, brush selection

### Filter Implementation Strategy

**Visibility mask approach**:
```javascript
// visibility[i] = 1 if point i passes all filters, 0 otherwise
const visible = new Uint8Array(N);

function applyFilters(filters) {
  for (let i = 0; i < N; i++) {
    visible[i] = 1;  // Start visible

    // Time filter
    if (filters.time) {
      const t = times[i];
      if (t < filters.time.min || t > filters.time.max) {
        visible[i] = 0;
        continue;
      }
    }

    // Heading filter
    if (filters.heading) {
      const h = headings[i];
      if (h < filters.heading.min || h > filters.heading.max) {
        visible[i] = 0;
        continue;
      }
    }

    // ... additional filters
  }

  // Update GPU buffer with new visibility
  updateVisibilityBuffer(visible);
}
```

### GPU-side Filtering

Two approaches:

**Approach A: CPU filter → GPU visibility attribute**
- Filter on CPU, set visibility array
- Upload visibility as vertex attribute
- Discard invisible in vertex shader

```glsl
attribute float a_visible;

void main() {
  if (a_visible < 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // Off-screen
    gl_PointSize = 0.0;
    return;
  }
  // ... normal rendering
}
```

**Approach B: GPU-side filter in shader**
- Upload filter parameters as uniforms
- Evaluate filter in vertex shader
- More complex but avoids CPU-GPU transfer

```glsl
uniform vec2 u_timeRange;
attribute float a_time;

void main() {
  if (a_time < u_timeRange.x || a_time > u_timeRange.y) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  // ... normal rendering
}
```

**Recommendation**: Start with Approach A (CPU filtering) for flexibility. Migrate to Approach B for specific high-frequency filters.

### Filter Performance

For 100k points:
- CPU iteration: ~1-5ms (acceptable)
- GPU buffer update: ~1-2ms
- Total filter response: < 10ms ✓

---

## 6. Color Mapping

### Color by Field

Map any numeric field to a color scale:

```javascript
import { scaleSequential } from 'd3-scale';
import { interpolateViridis } from 'd3-scale-chromatic';

const colorScale = scaleSequential(interpolateViridis)
  .domain([minTime, maxTime]);

// Populate color buffer
for (let i = 0; i < N; i++) {
  const color = d3.color(colorScale(times[i]));
  colors[i * 4 + 0] = color.r;
  colors[i * 4 + 1] = color.g;
  colors[i * 4 + 2] = color.b;
  colors[i * 4 + 3] = 255;  // alpha
}
```

### Multi-color Support

Allow user to switch color mapping:

| Field | Color Scale | Example |
|-------|-------------|---------|
| time | Sequential (Viridis) | Temporal progression |
| heading | Cyclic (HSL hue) | Direction encoding |
| pitch | Diverging (RdBu) | Up/down orientation |
| roll | Diverging (PiYG) | Left/right tilt |

### Color Update Performance

Recomputing 100k colors: ~10-50ms
- Acceptable for user-initiated changes
- Cache color buffers if switching frequently

---

## 7. Web Worker Architecture

### Worker Responsibilities

```
┌─────────────────────────────────────────────────────────────┐
│                       Main Thread                           │
├─────────────────────────────────────────────────────────────┤
│  - User interaction                                         │
│  - WebGL rendering                                          │
│  - UI updates                                               │
│  - Coordinate worker tasks                                  │
└─────────────────────────────────────────────────────────────┘
                            ↕ postMessage
┌─────────────────────────────────────────────────────────────┐
│                     Data Worker                             │
├─────────────────────────────────────────────────────────────┤
│  - Parse large datasets                                     │
│  - Build spatial index                                      │
│  - Execute filters                                          │
│  - Compute statistics                                       │
└─────────────────────────────────────────────────────────────┘
```

### Transferable Objects

For zero-copy data transfer:

```javascript
// Main thread
const positions = new Float32Array(N * 2);
worker.postMessage({ positions }, [positions.buffer]);
// positions is now neutered (unusable) in main thread

// Worker receives ownership
self.onmessage = (e) => {
  const { positions } = e.data;
  // positions is fully usable here
};
```

**Key benefit**: No serialization overhead for large typed arrays

### Worker Message Protocol

```typescript
type WorkerMessage =
  | { type: 'PARSE_DATA', payload: { source: string | ArrayBuffer } }
  | { type: 'BUILD_INDEX', payload: { positions: Float32Array } }
  | { type: 'APPLY_FILTER', payload: { filters: FilterSpec } }
  | { type: 'QUERY_POINT', payload: { x: number, y: number, radius: number } };

type WorkerResponse =
  | { type: 'DATA_READY', payload: { positions, times, ... } }
  | { type: 'INDEX_READY', payload: { /* serialized quadtree */ } }
  | { type: 'FILTER_RESULT', payload: { visible: Uint8Array } }
  | { type: 'QUERY_RESULT', payload: { indices: number[] } };
```

---

## 8. Data Loading Example Flow

```
User loads 100k point dataset:

1. Main: Fetch file, stream to Worker
   └─▶ Worker: Parse CSV/JSON incrementally
       └─▶ Worker: postMessage({ type: 'PROGRESS', count: 25000 })
       └─▶ Main: Update loading indicator

2. Worker: Parsing complete, transfer typed arrays
   └─▶ Main: Receive positions, times, headings, etc.

3. Main: Request index build (async)
   └─▶ Worker: Build quadtree (~100ms)
   └─▶ Main: Continue rendering without index

4. Main: Project coordinates (d3-geo)
   └─▶ Main: Upload to GPU
   └─▶ Main: First render!  (< 500ms from file load)

5. Worker: Index ready
   └─▶ Main: Enable hover, selection features

6. User pans map
   └─▶ Main: Update GPU transform uniform
   └─▶ GPU: Re-render (no data transfer)
   └─▶ 60 FPS maintained

7. User applies time filter
   └─▶ Main: Send filter to Worker
   └─▶ Worker: Apply filter, return visibility mask
   └─▶ Main: Update visibility buffer
   └─▶ GPU: Re-render with filter
   └─▶ < 50ms response
```

---

## 9. Summary

| Component | Technology | Rationale |
|-----------|------------|-----------|
| Storage | Float32Array (SoA) | Memory efficiency, GPU compatibility |
| Parsing | Streaming + Worker | Non-blocking, progressive |
| Projection | d3-geo | Proven, accurate |
| Spatial index | d3-quadtree | O(log N) queries |
| Filtering | CPU + GPU visibility | Flexible, fast |
| Colors | d3-scale-chromatic | Quality palettes |
| Threading | Web Worker | Non-blocking heavy ops |
| Transfer | Transferable objects | Zero-copy performance |
