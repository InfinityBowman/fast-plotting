# Geographic Projection and Map Rendering

## Overview

This document covers rendering a world map base layer and projecting geographic coordinates (lat/lon) to screen coordinates without external mapping libraries.

---

## 1. Projection Options

### Web Mercator (EPSG:3857)

The de facto standard for web maps (Google Maps, OpenStreetMap, Mapbox).

**Characteristics:**
- Conformal (preserves angles/shapes locally)
- Latitude limited to ~85° (cuts off polar regions)
- Extreme area distortion at high latitudes
- Simple math, fast computation

**Formula:**
```
x = longitude × (width / 360)
y = (width / (2π)) × ln(tan(π/4 + latitude × π/360))
```

**D3 implementation:**
```javascript
const projection = d3.geoMercator()
  .scale(width / (2 * Math.PI))
  .translate([width / 2, height / 2]);
```

### Equirectangular (Plate Carrée)

Simplest projection—direct mapping of lat/lon to x/y.

**Characteristics:**
- Neither conformal nor equal-area
- Preserves distances along meridians
- Shows entire globe including poles
- Extremely fast computation

**Formula:**
```
x = longitude × (width / 360) + width / 2
y = height / 2 - latitude × (height / 180)
```

**D3 implementation:**
```javascript
const projection = d3.geoEquirectangular()
  .scale(width / (2 * Math.PI))
  .translate([width / 2, height / 2]);
```

### Natural Earth

Compromise projection balancing shape and area distortion.

**Characteristics:**
- Visually pleasing for world maps
- Curved parallels, straight central meridian
- Neither conformal nor equal-area (compromise)
- More complex math

**D3 implementation:**
```javascript
const projection = d3.geoNaturalEarth1()
  .scale(width / 5.5)
  .translate([width / 2, height / 2]);
```

### Recommendation

| Use Case | Projection | Rationale |
|----------|------------|-----------|
| Interactive pan/zoom | Web Mercator | Standard, user expectations |
| Overview display | Natural Earth | Better visual balance |
| Simple/fast | Equirectangular | Trivial math |

**Primary choice: Web Mercator** for consistency with web mapping conventions.

---

## 2. D3-Geo Usage

### Projection Setup

```javascript
import { geoMercator, geoPath } from 'd3-geo';

// Create projection
const projection = geoMercator()
  .center([0, 0])                    // Center point [lon, lat]
  .scale(150)                        // Zoom level
  .translate([width / 2, height / 2]); // Center on canvas

// Project a single point
const [x, y] = projection([longitude, latitude]);

// Inverse projection (screen → lat/lon)
const [lon, lat] = projection.invert([screenX, screenY]);
```

### Batch Projection Performance

For 100k+ points, projection is a significant cost:

```javascript
// SLOW: Project each point individually
for (let i = 0; i < N; i++) {
  const [x, y] = projection([lons[i], lats[i]]);
  screenCoords[i * 2] = x;
  screenCoords[i * 2 + 1] = y;
}
// ~50-200ms for 100k points

// FASTER: Manual projection math
const scale = projection.scale();
const [tx, ty] = projection.translate();
const RAD = Math.PI / 180;

for (let i = 0; i < N; i++) {
  const lon = lons[i];
  const lat = lats[i];

  // Mercator projection
  const x = scale * lon * RAD + tx;
  const y = -scale * Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2)) + ty;

  screenCoords[i * 2] = x;
  screenCoords[i * 2 + 1] = y;
}
// ~20-50ms for 100k points
```

### GPU-Side Projection

Move projection into vertex shader for ultimate performance:

```glsl
uniform float u_scale;
uniform vec2 u_translate;

attribute vec2 a_latlon;  // [lat, lon] pairs

const float PI = 3.141592653589793;
const float RAD = PI / 180.0;

void main() {
  float lon = a_latlon.y;
  float lat = a_latlon.x;

  // Mercator projection
  float x = u_scale * lon * RAD + u_translate.x;
  float y = -u_scale * log(tan(PI / 4.0 + lat * RAD / 2.0)) + u_translate.y;

  // ... continue with transform and clip space conversion
}
```

**Trade-off**: GPU projection couples projection to pan/zoom, complicating the math. CPU pre-projection with GPU transform is simpler.

---

## 3. World Map Data

### Data Source: Natural Earth

[Natural Earth](https://www.naturalearthdata.com/) provides free public domain map data at multiple scales:

| Scale | Resolution | File Size | Use Case |
|-------|------------|-----------|----------|
| 1:110m | Low | ~100 KB | World overview |
| 1:50m | Medium | ~500 KB | Country level |
| 1:10m | High | ~5 MB | Detailed zoom |

### GeoJSON Format

```json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "properties": { "name": "United States" },
      "geometry": {
        "type": "MultiPolygon",
        "coordinates": [[[[...]]]]
      }
    }
  ]
}
```

### TopoJSON (Recommended)

TopoJSON is more compact—typically 80% smaller than GeoJSON:

```javascript
import { feature } from 'topojson-client';

// Convert TopoJSON to GeoJSON for rendering
const worldTopoJSON = await fetch('world-110m.json').then(r => r.json());
const countries = feature(worldTopoJSON, worldTopoJSON.objects.countries);
```

### Embedding Map Data

For zero external dependencies, embed simplified map data:

```javascript
// Simplified world boundaries as coordinate arrays
const worldBoundaries = {
  type: 'FeatureCollection',
  features: [
    // Pre-simplified country polygons
    // ~50-100 KB for recognizable world map
  ]
};
```

---

## 4. Map Rendering with WebGL

### Line Rendering Approach

World boundaries are rendered as lines (country borders, coastlines).

**Vertex data structure:**
```javascript
// Flatten GeoJSON coordinates to line segments
const lineVertices = [];

for (const feature of countries.features) {
  for (const ring of feature.geometry.coordinates) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [lon1, lat1] = ring[i];
      const [lon2, lat2] = ring[i + 1];

      // Project to screen coordinates
      const [x1, y1] = projection([lon1, lat1]);
      const [x2, y2] = projection([lon2, lat2]);

      lineVertices.push(x1, y1, x2, y2);
    }
  }
}

const mapBuffer = new Float32Array(lineVertices);
```

### Line Vertex Shader

```glsl
attribute vec2 a_position;
uniform mat3 u_transform;
uniform vec2 u_resolution;

void main() {
  vec3 transformed = u_transform * vec3(a_position, 1.0);
  vec2 clipSpace = (transformed.xy / u_resolution) * 2.0 - 1.0;
  clipSpace.y *= -1.0;
  gl_Position = vec4(clipSpace, 0.0, 1.0);
}
```

### Line Fragment Shader

```glsl
precision highp float;
uniform vec4 u_color;

void main() {
  gl_FragColor = u_color;
}
```

### Drawing Lines

```javascript
// Set up line program and buffers
gl.useProgram(lineProgram);
gl.bindBuffer(gl.ARRAY_BUFFER, mapBuffer);
gl.vertexAttribPointer(a_position, 2, gl.FLOAT, false, 0, 0);

// Draw country borders
gl.uniform4f(u_color, 0.5, 0.5, 0.5, 1.0);  // Gray
gl.drawArrays(gl.LINES, 0, lineVertexCount / 2);
```

### Anti-Aliased Lines

WebGL `gl.LINES` produces 1px aliased lines. For better quality:

**Option A: Line width (limited support)**
```javascript
gl.lineWidth(2.0);  // Often ignored on modern GPUs
```

**Option B: Render as thin quads**
```glsl
// Expand line to quad in vertex shader
// More complex but produces anti-aliased lines
```

**Option C: Accept 1px lines**
For map boundaries, 1px lines are often acceptable.

---

## 5. Land/Ocean Fill

### Polygon Rendering

Filling countries/continents requires polygon triangulation.

**Earcut triangulation:**
```javascript
import earcut from 'earcut';  // Small library, ~3KB

function triangulatePolygon(coordinates) {
  const flat = coordinates.flat();
  const indices = earcut(flat);
  return { vertices: flat, indices };
}
```

**Alternative: Pre-triangulated data**
Include pre-triangulated geometry in the data bundle.

### Rendering Filled Polygons

```javascript
// Land fill (beneath borders)
gl.uniform4f(u_color, 0.95, 0.95, 0.95, 1.0);  // Light gray
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, landIndexBuffer);
gl.drawElements(gl.TRIANGLES, landIndexCount, gl.UNSIGNED_SHORT, 0);

// Then render borders on top
gl.uniform4f(u_color, 0.5, 0.5, 0.5, 1.0);
gl.drawArrays(gl.LINES, 0, borderVertexCount);
```

### Ocean as Background

Simpler approach—fill canvas with ocean color, render land on top:

```javascript
gl.clearColor(0.85, 0.92, 0.97, 1.0);  // Light blue ocean
gl.clear(gl.COLOR_BUFFER_BIT);

// Render land polygons in land color
// Render borders on top
```

---

## 6. Level of Detail (LOD)

### Multi-Resolution Map Data

Load different map resolutions based on zoom:

```javascript
const mapLOD = {
  low: null,    // 110m - always loaded
  medium: null, // 50m - loaded when zoom > 2
  high: null,   // 10m - loaded when zoom > 4
};

async function updateMapLOD(zoom) {
  if (zoom > 4 && !mapLOD.high) {
    mapLOD.high = await loadMap('world-10m.json');
  } else if (zoom > 2 && !mapLOD.medium) {
    mapLOD.medium = await loadMap('world-50m.json');
  }
}

function getMapData(zoom) {
  if (zoom > 4 && mapLOD.high) return mapLOD.high;
  if (zoom > 2 && mapLOD.medium) return mapLOD.medium;
  return mapLOD.low;
}
```

### Dynamic Simplification

Simplify geometry based on zoom level:

```javascript
// Douglas-Peucker simplification
function simplifyLine(coords, tolerance) {
  // Implementation or use d3.geoTransform with simplification
}

// Tolerance based on zoom
const tolerance = 1 / (zoom * zoom);
```

---

## 7. Viewport Culling

### Clip to Visible Bounds

Only render map features intersecting the viewport:

```javascript
function getVisibleBounds(projection, width, height) {
  const topLeft = projection.invert([0, 0]);
  const bottomRight = projection.invert([width, height]);

  return {
    minLon: topLeft[0],
    maxLon: bottomRight[0],
    minLat: bottomRight[1],
    maxLat: topLeft[1],
  };
}

function isFeatureVisible(feature, bounds) {
  const bbox = feature.bbox || computeBBox(feature);
  return !(
    bbox[2] < bounds.minLon ||
    bbox[0] > bounds.maxLon ||
    bbox[3] < bounds.minLat ||
    bbox[1] > bounds.maxLat
  );
}
```

### GPU Clipping

Let the GPU handle clipping via clip space:

```glsl
// Points outside [-1, 1] clip space are automatically culled
gl_Position = vec4(clipSpace, 0.0, 1.0);
```

For lines crossing the viewport edge, the GPU clips automatically.

---

## 8. Projection Pan/Zoom

### Zoom Behavior

```javascript
let zoom = 1;
let center = [0, 0];  // [lon, lat]

function updateProjection() {
  projection
    .center(center)
    .scale(baseScale * zoom)
    .translate([width / 2, height / 2]);

  // Re-project if needed, or update GPU transform
}
```

### Pan Constraints

Prevent panning beyond map bounds:

```javascript
function constrainCenter(center, zoom) {
  const maxLat = 85 - (85 / zoom);  // Mercator limit
  return [
    Math.max(-180, Math.min(180, center[0])),
    Math.max(-maxLat, Math.min(maxLat, center[1])),
  ];
}
```

### Zoom Constraints

```javascript
const MIN_ZOOM = 0.5;   // See whole world
const MAX_ZOOM = 100;   // Street level

function constrainZoom(zoom) {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}
```

---

## 9. Coordinate Systems Summary

```
┌─────────────────────────────────────────────────────────────┐
│                 Coordinate Transforms                        │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  Geographic (lat/lon)                                       │
│        ↓  d3.geoMercator() projection                       │
│  Projected (x, y in pixels)                                 │
│        ↓  viewTransform (pan/zoom matrix)                   │
│  Screen (x, y with pan/zoom applied)                        │
│        ↓  clipSpace conversion                              │
│  Clip Space (-1 to 1)                                       │
│        ↓  GPU viewport transform                            │
│  Device Pixels (framebuffer)                                │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

### Transform Application Points

| Transform | Where Applied | When Recomputed |
|-----------|---------------|-----------------|
| Projection | CPU (data load) | Projection type change |
| Pan/Zoom | GPU (uniform) | Every interaction |
| Clip space | GPU (shader) | Every frame |
| Viewport | GPU (automatic) | Canvas resize |

---

## 10. Implementation Checklist

### Map Layer Setup
- [ ] Choose projection (Mercator recommended)
- [ ] Obtain map data (Natural Earth 110m)
- [ ] Convert to GeoJSON/TopoJSON
- [ ] Extract line segments for borders
- [ ] Triangulate polygons for land fill (optional)
- [ ] Create WebGL buffers

### Projection System
- [ ] Implement projection function (d3-geo)
- [ ] Batch projection for points
- [ ] Inverse projection for interaction
- [ ] Pan/zoom state management
- [ ] Constraint enforcement

### Rendering
- [ ] Line shader program
- [ ] Polygon shader program (if filling)
- [ ] Layer ordering (map → points → selection)
- [ ] Anti-aliasing consideration

### Optimization
- [ ] LOD map loading
- [ ] Viewport culling
- [ ] Pre-projection caching

---

## References

- [D3-Geo Documentation](https://d3js.org/d3-geo)
- [Natural Earth Data](https://www.naturalearthdata.com/)
- [TopoJSON Specification](https://github.com/topojson/topojson-specification)
- [Map Projections Explained](https://www.axismaps.com/guide/map-projections)
- [Earcut Triangulation](https://github.com/mapbox/earcut)
