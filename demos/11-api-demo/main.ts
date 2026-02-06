/**
 * Demo 11: Using the FastPlot API
 */

import { createPlot, type ColorField } from '../../src';

async function main() {
  const container = document.getElementById('plotContainer')!;
  const statsEl = document.getElementById('stats')!;
  const colorBySelect = document.getElementById('colorBy') as HTMLSelectElement;
  const resetViewBtn = document.getElementById('resetView')!;
  const toggleBtn = document.getElementById('toggleAnnotations')!;
  const exportBtn = document.getElementById('exportPng')!;

  // Create the plot using the API
  const plot = createPlot({
    container,
    width: 800,
    height: 500,
    title: 'Geographic Data with FastPlot API',
    projection: 'mercator',
    coastlines: true,
  });

  // Load coastlines
  await plot.loadCoastlines('/output.geojson');

  // Load data
  statsEl.textContent = 'Loading data...';
  const response = await fetch('/data/points-100000.bin');
  const buffer = await response.arrayBuffer();
  plot.setData(buffer);
  statsEl.textContent = `${plot.getPointCount().toLocaleString()} points loaded`;

  // Add sample annotations
  const nycAnnotation = plot.addAnnotation({
    type: 'text',
    lat: 40.7,
    lon: -74.0,
    text: 'New York',
  });

  plot.addAnnotation({
    type: 'text',
    lat: 51.5,
    lon: -0.1,
    text: 'London',
  });

  plot.addAnnotation({
    type: 'text',
    lat: 35.7,
    lon: 139.7,
    text: 'Tokyo',
  });

  plot.addAnnotation({
    type: 'text',
    lat: -33.9,
    lon: 151.2,
    text: 'Sydney',
  });

  // Add a region annotation
  plot.addAnnotation({
    type: 'text',
    lat: 55,
    lon: 15,
    text: 'Europe',
    backgroundColor: 'rgba(37, 99, 235, 0.9)',
  });

  plot.addAnnotation({
    type: 'rect',
    lat1: 60,
    lon1: -10,
    lat2: 35,
    lon2: 40,
    color: [0.2, 0.5, 1.0, 0.5],
  });

  // Flight path lines
  plot.addAnnotation({
    type: 'line',
    points: [
      { lat: 40.7, lon: -74.0 },
      { lat: 51.5, lon: -0.1 },
    ],
    color: [0.9, 0.2, 0.2, 0.8],
  });

  plot.addAnnotation({
    type: 'line',
    points: [
      { lat: 37.8, lon: -122.4 },
      { lat: 35.7, lon: 139.7 },
    ],
    color: [0.2, 0.8, 0.4, 0.8],
  });

  // Add an icon annotation (aircraft SVG)
  plot.addAnnotation({
    type: 'icon',
    lat: 46,
    lon: -40,
    rotation: 45,
    svg: `<svg width="24" height="24" viewBox="0 0 24 24" fill="#dc2626">
      <path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/>
    </svg>`,
  });

  // Event handlers
  let annotationsVisible = true;

  colorBySelect.addEventListener('change', () => {
    plot.setColorBy(colorBySelect.value as ColorField);
  });

  resetViewBtn.addEventListener('click', () => {
    plot.resetView();
  });

  toggleBtn.addEventListener('click', () => {
    annotationsVisible = !annotationsVisible;
    plot.setAnnotationsVisible(annotationsVisible);
    toggleBtn.textContent = annotationsVisible ? 'Hide Annotations' : 'Show Annotations';
  });

  exportBtn.addEventListener('click', async () => {
    const blob = await plot.exportPng({ scale: 2 });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = `fastplot-${new Date().toISOString().slice(0, 10)}.png`;
    link.href = url;
    link.click();
    URL.revokeObjectURL(url);
  });

  // Hover events
  plot.onHover((e) => {
    if (e.point) {
      statsEl.textContent = `Hovering: lat=${e.point.lat.toFixed(2)}°, lon=${e.point.lon.toFixed(2)}°, heading=${e.point.heading.toFixed(0)}°`;
    } else {
      statsEl.textContent = `${plot.getPointCount().toLocaleString()} points loaded`;
    }
  });

  // Click events
  plot.onClick((e) => {
    if (e.point) {
      console.log('Clicked point:', e.point);
    }
  });
}

main();
