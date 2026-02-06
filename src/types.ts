/**
 * FastPlot Types
 */

export interface PlotOptions {
  container: HTMLElement;
  width?: number;
  height?: number;
  title?: string;
  xLabel?: string;
  yLabel?: string;
  projection?: 'mercator' | 'none';
  coastlines?: boolean;
}

export interface ViewState {
  centerX: number;
  centerY: number;
  zoom: number;
}

export interface DataPoint {
  lat: number;
  lon: number;
  time: number;
  heading: number;
  pitch: number;
  roll: number;
  x: number;  // projected x (mercator or raw)
  y: number;  // projected y (mercator or raw)
  index: number;
}

export type ColorField = 'lat' | 'lon' | 'time' | 'heading' | 'pitch' | 'roll';

export interface LineAnnotation {
  type: 'line';
  points: Array<{ lat: number; lon: number }>;
  color?: [number, number, number, number];
  width?: number;
}

export interface RectAnnotation {
  type: 'rect';
  lat1: number;
  lon1: number;
  lat2: number;
  lon2: number;
  color?: [number, number, number, number];
  fill?: boolean;
}

export interface TextAnnotation {
  type: 'text';
  lat: number;
  lon: number;
  text: string;
  color?: string;
  backgroundColor?: string;
}

export interface IconAnnotation {
  type: 'icon';
  lat: number;
  lon: number;
  svg: string;
  rotation?: number;
  scale?: number;
}

export type Annotation = LineAnnotation | RectAnnotation | TextAnnotation | IconAnnotation;

export interface AnnotationHandle {
  id: string;
  update: (annotation: Partial<Annotation>) => void;
  remove: () => void;
}

export interface ExportOptions {
  scale?: number;
  includeTitle?: boolean;
  includeAxes?: boolean;
  includeAnnotations?: boolean;
  backgroundColor?: string;
}

export interface HoverEvent {
  point: DataPoint | null;
  screenX: number;
  screenY: number;
}

export interface ClickEvent {
  point: DataPoint | null;
  screenX: number;
  screenY: number;
}
