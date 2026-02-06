/**
 * FastPlot - High-performance scatter plot library
 *
 * @example
 * ```typescript
 * import { createPlot } from 'fast-plotting';
 *
 * const plot = createPlot({
 *   container: document.getElementById('plot'),
 *   width: 800,
 *   height: 500,
 *   title: 'My Plot',
 *   projection: 'mercator',
 * });
 *
 * // Load binary data (6 floats per point: lat, lon, time, heading, pitch, roll)
 * const response = await fetch('/data.bin');
 * plot.setData(await response.arrayBuffer());
 *
 * // Color by field
 * plot.setColorBy('heading');
 *
 * // Add annotations
 * plot.addAnnotation({ type: 'text', lat: 40.7, lon: -74, text: 'NYC' });
 *
 * // Events
 * plot.onHover((e) => console.log(e.point));
 * plot.onClick((e) => console.log('Clicked:', e.point));
 *
 * // Export
 * const blob = await plot.exportPng({ scale: 2 });
 *
 * // Cleanup
 * plot.destroy();
 * ```
 */

export { FastPlot } from './FastPlot';
export * from './types';

import { FastPlot } from './FastPlot';
import type { PlotOptions } from './types';

/**
 * Create a new FastPlot instance
 */
export function createPlot(options: PlotOptions): FastPlot {
  return new FastPlot(options);
}
