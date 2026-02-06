/**
 * Generate mock geospatial data for testing
 * Run with: npm run generate-data
 */

import { writeFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

interface DataPoint {
  lat: number;
  lon: number;
  time: number;
  heading: number;
  pitch: number;
  roll: number;
}

// Generate clustered points around major cities/regions
const clusters = [
  { lat: 40.7, lon: -74.0, spread: 5, weight: 0.15 },    // New York
  { lat: 51.5, lon: -0.1, spread: 3, weight: 0.12 },     // London
  { lat: 35.7, lon: 139.7, spread: 4, weight: 0.12 },    // Tokyo
  { lat: 37.8, lon: -122.4, spread: 3, weight: 0.08 },   // San Francisco
  { lat: -33.9, lon: 151.2, spread: 4, weight: 0.06 },   // Sydney
  { lat: 55.8, lon: 37.6, spread: 5, weight: 0.08 },     // Moscow
  { lat: 31.2, lon: 121.5, spread: 4, weight: 0.1 },     // Shanghai
  { lat: -23.5, lon: -46.6, spread: 5, weight: 0.06 },   // Sao Paulo
  { lat: 19.4, lon: -99.1, spread: 4, weight: 0.05 },    // Mexico City
  { lat: 28.6, lon: 77.2, spread: 5, weight: 0.08 },     // Delhi
  { lat: 0, lon: 20, spread: 40, weight: 0.1 },          // Scattered (Africa/Europe region)
];

function randomGaussian(): number {
  // Box-Muller transform
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function wrapLon(lon: number): number {
  // Wrap longitude to -180 to 180
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;
  return lon;
}

function generatePoint(index: number, totalPoints: number): DataPoint {
  // Select cluster based on weights
  let r = Math.random();
  let cluster = clusters[clusters.length - 1];
  for (const c of clusters) {
    if (r < c.weight) {
      cluster = c;
      break;
    }
    r -= c.weight;
  }

  // Generate position with Gaussian spread, clamped to valid bounds
  const lat = clamp(cluster.lat + randomGaussian() * cluster.spread, -80, 80);
  const lon = wrapLon(cluster.lon + randomGaussian() * cluster.spread);

  // Time: spread over a year (2024)
  const baseTime = new Date('2024-01-01').getTime();
  const yearMs = 365 * 24 * 60 * 60 * 1000;
  const time = baseTime + Math.random() * yearMs;

  // Heading: mostly random, slight bias toward east
  const heading = (Math.random() * 360 + 30 * randomGaussian()) % 360;

  // Pitch: mostly level with some variation
  const pitch = clamp(randomGaussian() * 15, -90, 90);

  // Roll: mostly level with occasional banking
  const roll = clamp(randomGaussian() * 20, -180, 180);

  return {
    lat: Math.round(lat * 10000) / 10000,
    lon: Math.round(lon * 10000) / 10000,
    time: Math.round(time),
    heading: Math.round(heading * 10) / 10,
    pitch: Math.round(pitch * 10) / 10,
    roll: Math.round(roll * 10) / 10,
  };
}

function generateDataset(count: number): DataPoint[] {
  const points: DataPoint[] = [];
  for (let i = 0; i < count; i++) {
    points.push(generatePoint(i, count));
  }
  return points;
}

// Generate different sizes
const sizes = [1000, 10000, 100000, 500000];

for (const size of sizes) {
  console.log(`Generating ${size.toLocaleString()} points...`);
  const data = generateDataset(size);

  // JSON format
  const jsonPath = resolve(__dirname, `../data/points-${size}.json`);
  writeFileSync(jsonPath, JSON.stringify(data));
  console.log(`  JSON: ${jsonPath} (${(JSON.stringify(data).length / 1024 / 1024).toFixed(2)} MB)`);

  // Binary format (more efficient)
  const buffer = new ArrayBuffer(size * 6 * 4); // 6 floats per point
  const floats = new Float32Array(buffer);
  for (let i = 0; i < size; i++) {
    const p = data[i];
    floats[i * 6 + 0] = p.lat;
    floats[i * 6 + 1] = p.lon;
    floats[i * 6 + 2] = p.time / 1000; // Convert to seconds for float32 precision
    floats[i * 6 + 3] = p.heading;
    floats[i * 6 + 4] = p.pitch;
    floats[i * 6 + 5] = p.roll;
  }
  const binPath = resolve(__dirname, `../data/points-${size}.bin`);
  writeFileSync(binPath, Buffer.from(buffer));
  console.log(`  Binary: ${binPath} (${(buffer.byteLength / 1024 / 1024).toFixed(2)} MB)`);
}

console.log('\nDone!');
