# Interaction Design

## Overview

This document covers user interaction patterns for pan, zoom, filtering, selection, and hover detection in a high-performance scatter plot visualization.

---

## 1. Pan and Zoom

### Interaction Patterns

| Action | Mouse | Touch | Keyboard |
|--------|-------|-------|----------|
| Pan | Drag | One-finger drag | Arrow keys |
| Zoom | Scroll wheel | Pinch | +/- keys |
| Zoom to point | Scroll at cursor | Double-tap | — |
| Reset view | Double-click | — | Home key |

### State Management

```typescript
interface ViewState {
  center: [number, number];  // [lon, lat] - geographic center
  zoom: number;              // Zoom level (1 = whole world)
  // Derived
  scale: number;             // Projection scale
  translate: [number, number]; // Pixel offset
}

const viewState: ViewState = {
  center: [0, 20],
  zoom: 1,
  scale: 150,
  translate: [width / 2, height / 2],
};
```

### Zoom Implementation

```javascript
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();

  // Zoom factor (1.1 = 10% per scroll tick)
  const zoomFactor = e.deltaY > 0 ? 1 / 1.1 : 1.1;
  const newZoom = constrainZoom(viewState.zoom * zoomFactor);

  // Zoom toward cursor position
  const rect = canvas.getBoundingClientRect();
  const mouseX = e.clientX - rect.left;
  const mouseY = e.clientY - rect.top;

  // Keep point under cursor stationary
  const zoomRatio = newZoom / viewState.zoom;
  viewState.translate[0] = mouseX - (mouseX - viewState.translate[0]) * zoomRatio;
  viewState.translate[1] = mouseY - (mouseY - viewState.translate[1]) * zoomRatio;

  viewState.zoom = newZoom;
  updateTransform();
});
```

### Pan Implementation

```javascript
let isPanning = false;
let panStart = [0, 0];

canvas.addEventListener('mousedown', (e) => {
  if (e.button === 0) {  // Left button
    isPanning = true;
    panStart = [e.clientX, e.clientY];
    canvas.style.cursor = 'grabbing';
  }
});

canvas.addEventListener('mousemove', (e) => {
  if (isPanning) {
    const dx = e.clientX - panStart[0];
    const dy = e.clientY - panStart[1];

    viewState.translate[0] += dx;
    viewState.translate[1] += dy;

    panStart = [e.clientX, e.clientY];
    updateTransform();
  }
});

canvas.addEventListener('mouseup', () => {
  isPanning = false;
  canvas.style.cursor = 'grab';
});
```

### Touch Support

```javascript
let touchState = {
  isPanning: false,
  isPinching: false,
  lastTouches: [],
  lastCenter: [0, 0],
  lastDistance: 0,
};

canvas.addEventListener('touchstart', (e) => {
  const touches = e.touches;

  if (touches.length === 1) {
    touchState.isPanning = true;
    touchState.lastTouches = [{ x: touches[0].clientX, y: touches[0].clientY }];
  } else if (touches.length === 2) {
    touchState.isPinching = true;
    touchState.lastCenter = getTouchCenter(touches);
    touchState.lastDistance = getTouchDistance(touches);
  }
});

canvas.addEventListener('touchmove', (e) => {
  e.preventDefault();
  const touches = e.touches;

  if (touchState.isPanning && touches.length === 1) {
    const dx = touches[0].clientX - touchState.lastTouches[0].x;
    const dy = touches[0].clientY - touchState.lastTouches[0].y;

    viewState.translate[0] += dx;
    viewState.translate[1] += dy;

    touchState.lastTouches = [{ x: touches[0].clientX, y: touches[0].clientY }];
    updateTransform();
  } else if (touchState.isPinching && touches.length === 2) {
    const center = getTouchCenter(touches);
    const distance = getTouchDistance(touches);

    // Pan
    const dx = center[0] - touchState.lastCenter[0];
    const dy = center[1] - touchState.lastCenter[1];
    viewState.translate[0] += dx;
    viewState.translate[1] += dy;

    // Zoom
    const zoomRatio = distance / touchState.lastDistance;
    viewState.zoom = constrainZoom(viewState.zoom * zoomRatio);

    touchState.lastCenter = center;
    touchState.lastDistance = distance;
    updateTransform();
  }
});

function getTouchCenter(touches) {
  return [
    (touches[0].clientX + touches[1].clientX) / 2,
    (touches[0].clientY + touches[1].clientY) / 2,
  ];
}

function getTouchDistance(touches) {
  const dx = touches[1].clientX - touches[0].clientX;
  const dy = touches[1].clientY - touches[0].clientY;
  return Math.sqrt(dx * dx + dy * dy);
}
```

### Momentum/Inertia

Smooth deceleration after pan release:

```javascript
let velocity = [0, 0];
const friction = 0.95;

canvas.addEventListener('mousemove', (e) => {
  if (isPanning) {
    const dx = e.clientX - panStart[0];
    const dy = e.clientY - panStart[1];
    velocity = [dx, dy];
    // ... apply pan
  }
});

canvas.addEventListener('mouseup', () => {
  isPanning = false;
  requestAnimationFrame(applyInertia);
});

function applyInertia() {
  if (Math.abs(velocity[0]) < 0.1 && Math.abs(velocity[1]) < 0.1) {
    return;
  }

  viewState.translate[0] += velocity[0];
  viewState.translate[1] += velocity[1];

  velocity[0] *= friction;
  velocity[1] *= friction;

  updateTransform();
  requestAnimationFrame(applyInertia);
}
```

---

## 2. Filtering

### Filter UI Components

```
┌─────────────────────────────────────────────────────────────┐
│                     Filter Panel                            │
├─────────────────────────────────────────────────────────────┤
│  Time Range    [====|------------|====]  Jan 1 - Dec 31    │
│  Heading       [==|----------------|==]  0° - 360°         │
│  Pitch         [========|---------|===]  -30° - 45°        │
│  Roll          [=====|--------------|=]  -90° - 90°        │
│                                                             │
│  Points visible: 45,234 / 100,000                          │
└─────────────────────────────────────────────────────────────┘
```

### Filter State

```typescript
interface FilterRange {
  min: number;
  max: number;
  enabled: boolean;
}

interface Filters {
  time: FilterRange;
  heading: FilterRange;
  pitch: FilterRange;
  roll: FilterRange;
}

const filters: Filters = {
  time: { min: 0, max: Infinity, enabled: false },
  heading: { min: 0, max: 360, enabled: false },
  pitch: { min: -90, max: 90, enabled: false },
  roll: { min: -180, max: 180, enabled: false },
};
```

### Filter Application

```javascript
function applyFilters() {
  const visible = new Uint8Array(N);
  let visibleCount = 0;

  for (let i = 0; i < N; i++) {
    let pass = true;

    if (filters.time.enabled) {
      const t = times[i];
      if (t < filters.time.min || t > filters.time.max) {
        pass = false;
      }
    }

    if (pass && filters.heading.enabled) {
      const h = headings[i];
      if (h < filters.heading.min || h > filters.heading.max) {
        pass = false;
      }
    }

    if (pass && filters.pitch.enabled) {
      const p = pitches[i];
      if (p < filters.pitch.min || p > filters.pitch.max) {
        pass = false;
      }
    }

    if (pass && filters.roll.enabled) {
      const r = rolls[i];
      if (r < filters.roll.min || r > filters.roll.max) {
        pass = false;
      }
    }

    visible[i] = pass ? 1 : 0;
    if (pass) visibleCount++;
  }

  updateVisibilityBuffer(visible);
  updateFilterStats(visibleCount);
}
```

### Debounced Filter Updates

Avoid excessive updates during slider drag:

```javascript
let filterTimeout = null;

function onFilterChange(filter, value) {
  filters[filter] = value;

  // Immediate visual feedback
  updateFilterUI();

  // Debounced data update
  clearTimeout(filterTimeout);
  filterTimeout = setTimeout(() => {
    applyFilters();
  }, 50);  // 50ms debounce
}
```

### Range Slider Component

Custom HTML range slider for filter controls:

```html
<div class="range-slider">
  <input type="range" class="range-min" min="0" max="360" value="0">
  <input type="range" class="range-max" min="0" max="360" value="360">
  <div class="range-track"></div>
  <div class="range-selected"></div>
</div>
```

---

## 3. Point Selection

### Selection Modes

| Mode | Trigger | Behavior |
|------|---------|----------|
| Single | Click | Select one point |
| Multi | Ctrl+Click | Add to selection |
| Rectangular | Drag box | Select all in box |
| Lasso | Shift+Drag | Select with freeform |

### Selection State

```typescript
interface SelectionState {
  indices: Set<number>;     // Selected point indices
  isSelecting: boolean;     // Active selection in progress
  selectionMode: 'single' | 'rect' | 'lasso';
  selectionStart: [number, number] | null;
  selectionPath: [number, number][];  // For lasso
}

const selection: SelectionState = {
  indices: new Set(),
  isSelecting: false,
  selectionMode: 'single',
  selectionStart: null,
  selectionPath: [],
};
```

### Single Point Selection

```javascript
canvas.addEventListener('click', (e) => {
  if (isPanning) return;  // Was a pan, not a click

  const rect = canvas.getBoundingClientRect();
  const screenX = e.clientX - rect.left;
  const screenY = e.clientY - rect.top;

  // Transform to data coordinates
  const [dataX, dataY] = screenToData(screenX, screenY);

  // Query quadtree for nearest point
  const searchRadius = 10 / viewState.zoom;  // 10 pixels
  const index = quadtree.find(dataX, dataY, searchRadius);

  if (index !== undefined) {
    if (e.ctrlKey || e.metaKey) {
      // Multi-select: toggle
      if (selection.indices.has(index)) {
        selection.indices.delete(index);
      } else {
        selection.indices.add(index);
      }
    } else {
      // Single select: replace
      selection.indices.clear();
      selection.indices.add(index);
    }
  } else if (!e.ctrlKey && !e.metaKey) {
    // Click on empty: clear selection
    selection.indices.clear();
  }

  updateSelectionBuffer();
  showSelectionDetails();
});
```

### Rectangular Selection (Brush)

```javascript
let brushRect = null;

canvas.addEventListener('mousedown', (e) => {
  if (e.shiftKey) {  // Shift+drag for brush
    const rect = canvas.getBoundingClientRect();
    selection.isSelecting = true;
    selection.selectionMode = 'rect';
    selection.selectionStart = [
      e.clientX - rect.left,
      e.clientY - rect.top,
    ];
    brushRect = { x: 0, y: 0, width: 0, height: 0 };
  }
});

canvas.addEventListener('mousemove', (e) => {
  if (selection.isSelecting && selection.selectionMode === 'rect') {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    brushRect = {
      x: Math.min(selection.selectionStart[0], x),
      y: Math.min(selection.selectionStart[1], y),
      width: Math.abs(x - selection.selectionStart[0]),
      height: Math.abs(y - selection.selectionStart[1]),
    };

    renderBrushOverlay(brushRect);
  }
});

canvas.addEventListener('mouseup', (e) => {
  if (selection.isSelecting && selection.selectionMode === 'rect') {
    // Convert brush rect to data coordinates
    const [minX, minY] = screenToData(brushRect.x, brushRect.y);
    const [maxX, maxY] = screenToData(
      brushRect.x + brushRect.width,
      brushRect.y + brushRect.height
    );

    // Query quadtree for points in rect
    const pointsInRect = [];
    quadtree.visit((node, x0, y0, x1, y1) => {
      if (!node.length) {
        const i = node.data;
        const x = screenCoords[i * 2];
        const y = screenCoords[i * 2 + 1];
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
          pointsInRect.push(i);
        }
      }
      return x0 > maxX || x1 < minX || y0 > maxY || y1 < minY;
    });

    // Update selection
    if (e.ctrlKey || e.metaKey) {
      pointsInRect.forEach(i => selection.indices.add(i));
    } else {
      selection.indices = new Set(pointsInRect);
    }

    selection.isSelecting = false;
    clearBrushOverlay();
    updateSelectionBuffer();
  }
});
```

### Selection Rendering

Update selection buffer and render highlighted:

```javascript
function updateSelectionBuffer() {
  const selected = new Uint8Array(N);

  for (const i of selection.indices) {
    selected[i] = 1;
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, buffers.selected);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, selected);
}
```

In render loop:
```javascript
// First pass: render all points
gl.useProgram(pointProgram);
gl.drawArrays(gl.POINTS, 0, N);

// Second pass: render selected with highlight
if (selection.indices.size > 0) {
  gl.useProgram(selectionProgram);
  gl.drawArrays(gl.POINTS, 0, N);
}
```

---

## 4. Hover and Tooltips

### Hover Detection

```javascript
let hoverIndex = null;
let hoverDebounce = null;

canvas.addEventListener('mousemove', (e) => {
  if (isPanning || selection.isSelecting) return;

  // Debounce hover detection
  clearTimeout(hoverDebounce);
  hoverDebounce = setTimeout(() => {
    const rect = canvas.getBoundingClientRect();
    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;

    const [dataX, dataY] = screenToData(screenX, screenY);
    const searchRadius = 8 / viewState.zoom;

    const index = quadtree.find(dataX, dataY, searchRadius);

    if (index !== hoverIndex) {
      hoverIndex = index;
      if (index !== undefined) {
        showTooltip(index, e.clientX, e.clientY);
      } else {
        hideTooltip();
      }
      updateHoverHighlight(index);
    }
  }, 16);  // ~60fps max check rate
});

canvas.addEventListener('mouseleave', () => {
  hoverIndex = null;
  hideTooltip();
  updateHoverHighlight(null);
});
```

### Tooltip Component

```javascript
const tooltip = document.createElement('div');
tooltip.className = 'scatter-tooltip';
tooltip.style.cssText = `
  position: absolute;
  background: rgba(0, 0, 0, 0.8);
  color: white;
  padding: 8px 12px;
  border-radius: 4px;
  font-size: 12px;
  pointer-events: none;
  z-index: 1000;
  display: none;
  white-space: nowrap;
`;
document.body.appendChild(tooltip);

function showTooltip(index, x, y) {
  const point = getPointData(index);

  tooltip.innerHTML = `
    <div><strong>Point ${index}</strong></div>
    <div>Lat: ${point.lat.toFixed(4)}°</div>
    <div>Lon: ${point.lon.toFixed(4)}°</div>
    <div>Time: ${formatTime(point.time)}</div>
    <div>Heading: ${point.heading.toFixed(1)}°</div>
    <div>Pitch: ${point.pitch.toFixed(1)}°</div>
    <div>Roll: ${point.roll.toFixed(1)}°</div>
  `;

  // Position tooltip (avoid screen edges)
  const offset = 15;
  let left = x + offset;
  let top = y + offset;

  const tooltipRect = tooltip.getBoundingClientRect();
  if (left + tooltipRect.width > window.innerWidth) {
    left = x - tooltipRect.width - offset;
  }
  if (top + tooltipRect.height > window.innerHeight) {
    top = y - tooltipRect.height - offset;
  }

  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
  tooltip.style.display = 'block';
}

function hideTooltip() {
  tooltip.style.display = 'none';
}
```

---

## 5. Keyboard Shortcuts

```javascript
document.addEventListener('keydown', (e) => {
  // Only if canvas is focused
  if (document.activeElement !== canvas) return;

  switch (e.key) {
    case 'ArrowUp':
      viewState.translate[1] += 50;
      break;
    case 'ArrowDown':
      viewState.translate[1] -= 50;
      break;
    case 'ArrowLeft':
      viewState.translate[0] += 50;
      break;
    case 'ArrowRight':
      viewState.translate[0] -= 50;
      break;
    case '+':
    case '=':
      viewState.zoom = constrainZoom(viewState.zoom * 1.2);
      break;
    case '-':
      viewState.zoom = constrainZoom(viewState.zoom / 1.2);
      break;
    case 'Home':
    case 'r':
      resetView();
      break;
    case 'Escape':
      selection.indices.clear();
      updateSelectionBuffer();
      break;
    case 'a':
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        selectAll();
      }
      break;
    default:
      return;
  }

  updateTransform();
});
```

---

## 6. Coordinate Transforms

### Screen to Data Coordinates

```javascript
function screenToData(screenX, screenY) {
  // Invert the view transform
  const dataX = (screenX - viewState.translate[0]) / viewState.scale;
  const dataY = (screenY - viewState.translate[1]) / viewState.scale;
  return [dataX, dataY];
}
```

### Data to Screen Coordinates

```javascript
function dataToScreen(dataX, dataY) {
  const screenX = dataX * viewState.scale + viewState.translate[0];
  const screenY = dataY * viewState.scale + viewState.translate[1];
  return [screenX, screenY];
}
```

### Screen to Geographic Coordinates

```javascript
function screenToGeo(screenX, screenY) {
  const [dataX, dataY] = screenToData(screenX, screenY);
  return projection.invert([dataX, dataY]);
}
```

---

## 7. Performance Considerations

### Throttle Expensive Operations

| Operation | Throttle | Reason |
|-----------|----------|--------|
| Pan update | Every frame | Visual feedback |
| Zoom update | Every frame | Visual feedback |
| Hover query | 16ms (60fps) | CPU cost |
| Filter apply | 50ms | GPU upload cost |
| Selection query | On release | Batch operation |

### Spatial Index Maintenance

The quadtree is built on projected coordinates. If projection changes:

```javascript
function onProjectionChange() {
  // Re-project all points
  reprojectPoints();

  // Rebuild spatial index
  rebuildQuadtree();
}
```

Pan/zoom does NOT require index rebuild—the transform is applied separately.

### Event Listener Cleanup

```javascript
class Visualization {
  constructor(canvas) {
    this.canvas = canvas;
    this.boundHandlers = {
      wheel: this.onWheel.bind(this),
      mousedown: this.onMouseDown.bind(this),
      mousemove: this.onMouseMove.bind(this),
      mouseup: this.onMouseUp.bind(this),
    };

    this.attachListeners();
  }

  attachListeners() {
    for (const [event, handler] of Object.entries(this.boundHandlers)) {
      this.canvas.addEventListener(event, handler);
    }
  }

  destroy() {
    for (const [event, handler] of Object.entries(this.boundHandlers)) {
      this.canvas.removeEventListener(event, handler);
    }
  }
}
```

---

## 8. Accessibility

### Keyboard Navigation

- Tab to focus canvas
- Arrow keys for pan
- +/- for zoom
- Enter to select at center
- Escape to clear selection

### Screen Reader Support

```javascript
// Announce selection changes
function announceSelection() {
  const count = selection.indices.size;
  const announcement = count === 0
    ? 'Selection cleared'
    : `${count} point${count === 1 ? '' : 's'} selected`;

  // Use ARIA live region
  const liveRegion = document.getElementById('aria-live');
  liveRegion.textContent = announcement;
}
```

```html
<div id="aria-live" aria-live="polite" aria-atomic="true" class="sr-only"></div>
```

### Focus Indicators

```css
canvas:focus {
  outline: 2px solid #0066cc;
  outline-offset: 2px;
}
```

---

## 9. Summary

### Interaction Matrix

| Feature | Mouse | Touch | Keyboard |
|---------|-------|-------|----------|
| Pan | Drag | 1-finger | Arrows |
| Zoom | Wheel | Pinch | +/- |
| Select single | Click | Tap | Enter |
| Select multi | Ctrl+Click | — | Ctrl+Enter |
| Select rect | Shift+Drag | — | — |
| Deselect | Click empty | Tap empty | Escape |
| Hover | Move | — | — |
| Reset | Double-click | — | Home |

### Event Flow

```
User Input
    ↓
Event Handler (mouse/touch/keyboard)
    ↓
Update State (view/selection/filter)
    ↓
Update GPU (uniforms/buffers)
    ↓
Request Render
    ↓
WebGL Draw
    ↓
Screen Update
```
