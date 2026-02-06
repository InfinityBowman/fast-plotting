# Alternatives Considered

## Overview

This document records the key technical decisions made during the exploration phase, including alternatives that were considered and rejected, with rationale for each choice.

---

## 1. Rendering Technology

### Decision: WebGL

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **SVG** | Native events, CSS styling, accessibility | Max ~1k points, poor pan/zoom | Rejected |
| **Canvas 2D** | Simpler API, good for 10k points | CPU-bound, struggles at 100k | Rejected |
| **WebGL** | GPU acceleration, handles 1M+ points | Complex API, shader knowledge | **Selected** |
| **WebGPU** | Next-gen GPU API, better perf | Limited browser support (2024) | Future consideration |

### Rationale
WebGL is the only technology capable of achieving 60 FPS with 100k+ points. The complexity cost is justified by the 50-100x performance improvement over Canvas 2D at scale.

### Alternative Recovery
If WebGL fails (context loss, no support), fall back to Canvas 2D with reduced point count and simplified rendering.

---

## 2. Data Structure

### Decision: Struct of Arrays (SoA) with Float32Array

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Array of Objects** | Intuitive, easy debugging | 6-8x memory overhead, GC pressure | Rejected |
| **Array of Structs (typed)** | Better locality for per-point ops | Harder to update single field | Rejected |
| **Struct of Arrays** | Efficient field iteration, GPU-friendly | Slightly more complex indexing | **Selected** |

### Rationale
SoA allows efficient iteration over single fields (e.g., all times for filtering) and maps cleanly to WebGL vertex attributes. Memory reduction is critical at 100k+ points.

### Trade-off Accepted
Index arithmetic (`positions[i * 2]`, `positions[i * 2 + 1]`) is more error-prone than object access (`points[i].x`, `points[i].y`). Mitigated with accessor functions and TypeScript types.

---

## 3. Map Projection

### Decision: Web Mercator (via d3-geo)

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Equirectangular** | Simplest math, fastest | Distortion, unfamiliar | Rejected |
| **Web Mercator** | User expectation (Google Maps), standard | Polar cutoff, area distortion | **Selected** |
| **Natural Earth** | Beautiful, balanced distortion | Complex math, less familiar | Future option |
| **Custom projection** | Full control | Development time, testing | Rejected |

### Rationale
Users expect pan/zoom to behave like Google Maps or OpenStreetMap. Web Mercator matches these conventions exactly. D3-geo provides tested, accurate implementation.

### Alternative Recovery
Support projection switching in the UI. Pre-project data for Mercator; re-project on-demand for alternatives.

---

## 4. Spatial Indexing

### Decision: Quadtree (d3-quadtree)

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **No index (linear scan)** | Zero setup cost | O(N) queries, too slow at 100k | Rejected |
| **Quadtree** | O(log N) 2D queries, simple | Rebuild on projection change | **Selected** |
| **R-tree** | Better for complex shapes | Overkill for points | Rejected |
| **Grid hash** | O(1) average lookup | Memory-intensive, edge cases | Rejected |
| **Geohash** | String-based prefix search | More complex, less efficient for viz | Rejected |

### Rationale
Quadtree is ideal for 2D point data with range queries. D3's implementation is battle-tested and integrates well with the D3 ecosystem. O(log N) is sufficient for interactive performance.

### Trade-off Accepted
Index must be rebuilt when projection changes. Acceptable because projection changes are rare (user-initiated), not continuous like pan/zoom.

---

## 5. Pan/Zoom Transform

### Decision: GPU uniform-based transform

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Re-project all points** | Accurate, conceptually simple | O(N) per frame, kills perf | Rejected |
| **CPU transform, re-upload** | Moderate perf | Buffer upload still expensive | Rejected |
| **GPU uniform transform** | Instant updates, ~0ms | All transform in shader | **Selected** |
| **GPU compute (WebGL 2)** | Maximum flexibility | Complexity, compatibility | Future option |

### Rationale
Updating a single uniform value is essentially free (< 0.1ms). All transformation math happens in the vertex shader, which runs in parallel on the GPU. This is why WebGL achieves 60 FPS pan/zoom with millions of points.

### Limitation Accepted
Projection must be pre-computed on the CPU. We cannot change projection type during pan/zoom without re-projecting all points.

---

## 6. Filtering Approach

### Decision: CPU filter with GPU visibility attribute

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Remove points from buffer** | Clean data | Expensive re-upload, reindex | Rejected |
| **CPU filter, visibility attr** | Flexible, debuggable | Small CPU cost per filter | **Selected** |
| **GPU compute filter** | Fastest possible | Complex, compatibility limits | Future option |
| **Shader-uniform filter** | Zero CPU cost | Limited filter complexity | Partial adoption |

### Rationale
CPU filtering with a visibility attribute provides the best flexibility/performance trade-off. Filter logic can be arbitrarily complex. For simple range filters, shader-uniform approach can supplement.

### Hybrid Approach
Simple range filters (time, heading) can be done entirely in the shader via uniforms. Complex filters (multi-condition, user-defined) use CPU with visibility attribute.

---

## 7. D3 Integration

### Decision: D3 as utility library only

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Full D3 (SVG/Canvas)** | Complete ecosystem | Performance collapse at scale | Rejected |
| **D3 utilities only** | Best of both worlds | Manual rendering setup | **Selected** |
| **No D3, custom everything** | Zero dependencies | Reinventing the wheel | Rejected |
| **Alternative viz library** | Potentially simpler | External dependency, less control | Rejected |

### Rationale
D3's computational modules (d3-geo, d3-scale, d3-quadtree, d3-array) are excellent and rendering-agnostic. Using them for math while implementing custom WebGL rendering provides optimal performance with proven utilities.

### Modules Used
- d3-geo (projection)
- d3-quadtree (spatial index)
- d3-scale (data mapping)
- d3-scale-chromatic (color palettes)
- d3-array (statistics)

### Modules Avoided
- d3-selection (DOM)
- d3-transition (animation)
- d3-zoom (DOM-based)

---

## 8. Map Data Source

### Decision: Natural Earth (embedded TopoJSON)

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **No map** | Zero overhead | Lost geographic context | Rejected |
| **Tile service** | High detail, standard | Network dependency, complexity | Rejected |
| **Natural Earth GeoJSON** | Free, good quality | Large file size (~5MB for detail) | Partial |
| **Natural Earth TopoJSON** | Compact (~500KB), sufficient detail | Requires topojson-client | **Selected** |
| **Custom simplified** | Minimal size | Development effort | Future option |

### Rationale
TopoJSON provides 80% size reduction over GeoJSON. Natural Earth is public domain and well-maintained. For a scatter plot overlay, 110m resolution is sufficient; higher detail can be loaded on zoom.

### Loading Strategy
- Embed 110m TopoJSON in bundle (~100KB)
- Lazy-load 50m/10m on zoom if needed
- No tile service dependency

---

## 9. WebGL Library

### Decision: Raw WebGL (no wrapper)

### Alternatives Considered

| Option | Size | Pros | Cons | Verdict |
|--------|------|------|------|---------|
| **Raw WebGL** | 0 KB | Full control, no dependencies | More boilerplate | **Selected** |
| **regl** | ~40 KB | Functional API, less code | Learning curve, dependency | Considered |
| **twgl.js** | ~20 KB | Utility functions | Still low-level | Considered |
| **Three.js** | ~500 KB | High-level, many features | Overkill for 2D points | Rejected |
| **Pixi.js** | ~200 KB | 2D-focused, sprites | Extra abstraction layer | Rejected |

### Rationale
The project requirement states "no external libraries except potentially d3." Raw WebGL keeps the bundle minimal and provides full control over performance-critical rendering code.

### Reconsideration Trigger
If development velocity becomes a concern, regl could be added. Its functional API reduces WebGL boilerplate significantly while adding only ~40KB.

---

## 10. Threading Model

### Decision: Main thread + single data worker

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Single thread** | Simplest | UI blocking on heavy ops | Rejected |
| **Main + data worker** | Non-blocking loads, simple | One worker limit | **Selected** |
| **Worker pool** | Max parallelism | Complexity, message overhead | Future option |
| **SharedArrayBuffer** | Zero-copy shared data | Security headers, complexity | Future option |

### Rationale
A single data worker handles parsing, index building, and filtering. This prevents UI blocking without the complexity of worker coordination. For 100k points, single-worker throughput is sufficient.

### Scalability Path
If supporting 1M+ points, consider:
- Worker pool for parallel parsing
- SharedArrayBuffer for shared typed arrays
- OffscreenCanvas for parallel rendering

---

## 11. Color Scheme

### Decision: D3-scale-chromatic with user selection

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Single hardcoded palette** | Simple | Inflexible | Rejected |
| **D3-scale-chromatic** | Perceptually uniform, tested | Dependency | **Selected** |
| **Custom palettes** | Full control | Color science is hard | Rejected |
| **User-provided CSS** | Maximum flexibility | Error-prone | Rejected |

### Rationale
D3's color scales are designed by color scientists for data visualization. They're perceptually uniform, colorblind-accessible, and handle edge cases. No reason to reinvent this.

### Included Scales
- Sequential: Viridis, Plasma, Inferno, Magma
- Diverging: RdBu, PiYG, BrBG
- Cyclic: Rainbow (for heading/direction)

---

## 12. Build System

### Decision: Vite + TypeScript

### Alternatives Considered

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **No build (vanilla JS)** | Zero setup | No types, poor DX | Rejected |
| **Webpack** | Mature, flexible | Complex config, slower | Rejected |
| **Vite** | Fast, simple, modern | Newer | **Selected** |
| **esbuild only** | Fastest | Less ecosystem | Considered |
| **Rollup** | Tree-shaking, libraries | More config than Vite | Rejected |

### Rationale
Vite provides fast development experience with minimal configuration. TypeScript catches errors early and documents the API. Both are well-supported in 2024+.

---

## Summary of Key Decisions

| Area | Decision | Primary Reason |
|------|----------|----------------|
| Rendering | WebGL | Performance at scale |
| Data | Struct of Arrays | Memory + GPU efficiency |
| Projection | Web Mercator | User familiarity |
| Spatial Index | Quadtree | O(log N) 2D queries |
| Pan/Zoom | GPU uniform | 60 FPS guaranteed |
| Filtering | CPU + visibility attr | Flexibility |
| D3 Usage | Utilities only | Best of both worlds |
| Map Data | TopoJSON embedded | Compact, no network |
| WebGL | Raw (no wrapper) | No dependencies |
| Threading | Main + 1 worker | Simple, non-blocking |
| Colors | D3-scale-chromatic | Perceptually correct |
| Build | Vite + TypeScript | Modern DX |

---

## Decisions Deferred

| Decision | Defer Until | Reason |
|----------|-------------|--------|
| WebGPU adoption | Browser support >90% | Too early |
| SharedArrayBuffer | 1M+ point requirement | Complexity |
| Worker pool | Performance bottleneck | Premature optimization |
| Tile-based map | User requests detail | YAGNI |
| 3D visualization | User requirement | Scope creep |
