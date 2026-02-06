# Technology Assessment: Rendering Approaches for Large-Scale Visualization

## Overview

This document evaluates rendering technologies for displaying 100,000+ interactive scatter plot points on a geographic map. The assessment covers SVG, Canvas 2D, and WebGL, with specific attention to performance characteristics, memory usage, and interaction handling.

---

## 1. SVG (Scalable Vector Graphics)

### How It Works
SVG creates individual DOM elements for each rendered shape. Each point becomes a `<circle>` element that the browser must track, style, and composite.

### Performance Characteristics

| Data Points | Frame Rate | Interaction | Verdict |
|-------------|------------|-------------|---------|
| 100 | 60 FPS | Excellent | Viable |
| 1,000 | 60 FPS | Good | Viable |
| 5,000 | 30 FPS | Sluggish | Marginal |
| 10,000 | 10-15 FPS | Poor | Not viable |
| 100,000 | < 1 FPS | Unusable | Not viable |

### Advantages
- Native event handling (click, hover) per element
- CSS styling and animations
- Accessibility (screen readers can parse)
- Crisp vector rendering at any zoom
- Easy debugging (inspect individual elements)

### Limitations
- **DOM overhead**: Each element consumes ~500-1000 bytes of memory
- **Layout thrashing**: Browser recalculates layout on any change
- **No hardware acceleration**: Rasterization happens on CPU
- **Memory explosion**: 100,000 elements = 50-100MB just for DOM

### Conclusion
**Not viable** for 100k+ points. Maximum practical limit is ~1,000-2,000 elements.

---

## 2. Canvas 2D

### How It Works
Canvas provides a bitmap drawing surface. JavaScript calls draw pixels directly to a 2D context. After drawing, shapes become pixels with no retained structure.

### Performance Characteristics

| Data Points | Frame Rate | Interaction | Notes |
|-------------|------------|-------------|-------|
| 1,000 | 60 FPS | Excellent | Comfortable headroom |
| 10,000 | 60 FPS | Good | Near limit |
| 25,000 | 40 FPS | Moderate | Noticeable during pan |
| 50,000 | 22 FPS | Poor | Benchmark measured |
| 100,000 | 10-15 FPS | Unusable | Major stuttering |

### Key Benchmark Data
From direct comparisons:
- Canvas initialization: ~15ms (fast)
- Draw command (3,000 points): ~1.2ms per frame
- Context state changes (fill/stroke color): Expensive, must batch

### Advantages
- Single DOM element regardless of point count
- Relatively simple API
- Good for medium datasets (1k-10k)
- Better memory efficiency than SVG

### Limitations
- **CPU-bound**: All drawing computed on main thread
- **No retained structure**: Must redraw everything on pan/zoom
- **Context state overhead**: Color/style changes are expensive
- **Hit detection complexity**: Must implement manually (no click events on shapes)
- **Scaling artifacts**: Blurry on high-DPI displays without careful handling

### Optimization Techniques
```
1. Batch by color (minimize context state changes)
2. Use Path2D for complex shapes
3. Offscreen canvas for pre-rendering
4. requestAnimationFrame for draw loop
5. Dirty rectangle tracking
```

### Conclusion
**Viable for 10,000 points**, struggles beyond. Not recommended for 100k+ target.

---

## 3. WebGL

### How It Works
WebGL provides direct GPU access through vertex and fragment shaders. Points are uploaded to GPU memory as vertex buffers, and the GPU handles all transformation and rasterization in parallel.

### Performance Characteristics

| Data Points | Frame Rate | Interaction | Notes |
|-------------|------------|-------------|-------|
| 10,000 | 60 FPS | Excellent | Trivial workload |
| 50,000 | 58 FPS | Excellent | Benchmark measured |
| 100,000 | 45-60 FPS | Good | Target achieved |
| 500,000 | 30-45 FPS | Moderate | Still interactive |
| 1,000,000 | 20-30 FPS | Usable | Demonstrated with D3 |
| 20,000,000 | 10-15 FPS | Marginal | regl-scatterplot achieved |

### Key Benchmark Data
From direct comparisons:
- WebGL initialization: ~40ms (includes shader compilation)
- Draw command (3,000 points): ~0.01ms per frame (120x faster than Canvas)
- Pan/zoom: GPU uniform update only, no buffer reload needed

### Why WebGL Excels at Scale

1. **Parallel Processing**: GPU has thousands of cores vs CPU's few
2. **Native Transformations**: Pan/zoom handled in vertex shader
3. **Efficient Memory**: Typed arrays map directly to GPU buffers
4. **Batched Rendering**: Single draw call for all points
5. **Hardware Acceleration**: Purpose-built for this workload

### GPU Memory Considerations

```
Point data size calculation:
- Position: 2 floats × 4 bytes = 8 bytes
- Color: 4 bytes (RGBA packed or 4 floats = 16 bytes)
- Size: 1 float × 4 bytes = 4 bytes
- Metadata index: 4 bytes (for filtering lookup)
─────────────────────────────────
Total per point: 20-32 bytes

100,000 points = 2-3.2 MB GPU memory
1,000,000 points = 20-32 MB GPU memory
```

This is well within GPU memory limits (mobile: ~500MB, desktop: 2-24GB).

### Limitations
- **Context limit**: Max 16 WebGL contexts per browser
- **Initialization cost**: 40ms startup overhead
- **Shader complexity**: Requires GLSL knowledge
- **Hit detection**: Must implement ray casting or readback
- **Pixelation**: Not vector graphics; can appear blocky at extreme zoom
- **Mobile variance**: Performance varies significantly by device

### WebGL 2.0 Benefits
Modern browsers support WebGL 2.0, providing:
- Transform feedback (GPU-side data processing)
- Instanced rendering (efficient repeated geometry)
- More texture formats
- Integer attributes

### Conclusion
**Recommended choice** for 100k+ points. Only technology capable of target performance.

---

## 4. Comparison Matrix

| Criteria | SVG | Canvas 2D | WebGL |
|----------|-----|-----------|-------|
| **Max points @ 60fps** | 1,000 | 10,000 | 1,000,000+ |
| **Memory efficiency** | Poor | Moderate | Excellent |
| **Pan/zoom performance** | Poor | Moderate | Excellent |
| **Development complexity** | Low | Low | High |
| **Native hit detection** | Yes | No | No |
| **Vector quality** | Excellent | Good | Moderate |
| **Mobile support** | Good | Good | Variable |
| **Debugging** | Easy | Moderate | Hard |

---

## 5. D3.js Assessment

### Overview
D3 is a collection of modules, not a monolithic library. Many modules are rendering-agnostic and provide pure computation.

### Modules to USE (rendering-agnostic)

| Module | Purpose | Use Case |
|--------|---------|----------|
| `d3-scale` | Data → pixel mapping | Convert lat/lon to screen coordinates |
| `d3-geo` | Geographic projections | Mercator, orthographic, etc. |
| `d3-array` | Array utilities | min, max, extent, bisect |
| `d3-color` | Color manipulation | Parse, interpolate colors |
| `d3-interpolate` | Value interpolation | Smooth transitions |
| `d3-format` | Number formatting | Axis labels |
| `d3-time` | Time scales | Temporal data handling |

### Modules to AVOID (DOM-coupled)

| Module | Why Avoid |
|--------|-----------|
| `d3-selection` | Creates DOM elements; incompatible with WebGL |
| `d3-transition` | Animates DOM; use requestAnimationFrame instead |
| `d3-drag` | DOM event handling; implement custom for canvas |
| `d3-zoom` | DOM transform; extract math only or reimplement |

### D3-geo for Projections

D3-geo is particularly valuable:

```javascript
// Example: Mercator projection
const projection = d3.geoMercator()
  .center([0, 0])
  .scale(width / (2 * Math.PI))
  .translate([width / 2, height / 2]);

// Convert lat/lon to screen coordinates
const [x, y] = projection([longitude, latitude]);
```

**Performance note**: Projection calculations are CPU-bound. For 100k+ points:
- Pre-project on data load (one-time cost)
- Store projected coordinates in typed arrays
- Only re-project on projection change (not pan/zoom)

### Recommendation
Use D3 as a **utility library** for:
1. Geographic projection math
2. Scale creation
3. Color interpolation
4. Data extent calculation

Do NOT use D3 for rendering.

---

## 6. Technology Decision

### Primary: WebGL
- All point rendering
- Map base layer rendering
- Pan/zoom transformations

### Supporting: D3 (utility only)
- `d3-geo` for projection math
- `d3-scale` for data mapping
- `d3-array` for statistics

### Not Used
- SVG (performance)
- Canvas 2D (performance)
- D3 rendering/selection modules

---

## 7. WebGL Library Consideration

While the requirement states "no external libraries," there are lightweight WebGL utilities that reduce boilerplate:

| Library | Size | Benefit | Verdict |
|---------|------|---------|---------|
| Raw WebGL | 0 | Full control | Viable, more code |
| regl | 40KB | Functional API | Consider |
| twgl | 20KB | Utility functions | Consider |

**Recommendation**: Start with raw WebGL for learning/control. Consider regl if development velocity needed.

---

## 8. Browser Support

| Technology | Chrome | Firefox | Safari | Edge | Mobile |
|------------|--------|---------|--------|------|--------|
| WebGL 1.0 | 98%+ | 98%+ | 98%+ | 98%+ | 95%+ |
| WebGL 2.0 | 95%+ | 95%+ | 95%+ | 95%+ | 85%+ |

WebGL 1.0 is sufficient for our needs and has near-universal support.

---

## References

- [Scott Logic: Rendering 1M points with D3 + WebGL](https://blog.scottlogic.com/2020/05/01/rendering-one-million-points-with-d3.html)
- [Canvas vs WebGL Performance Comparison](https://semisignal.com/a-look-at-2d-vs-webgl-canvas-performance/)
- [Visual Cinnamon: Canvas vs SVG](https://www.visualcinnamon.com/2015/11/learnings-from-a-d3-js-addict-on-starting-with-canvas/)
- [regl-scatterplot: 20M points](https://github.com/flekschas/regl-scatterplot)
