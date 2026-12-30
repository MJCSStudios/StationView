/** @file Shared API contracts and DOM helpers. Client files compile as ordered global scripts; see tsconfig.json. */

/** Saved station coordinates in decimal degrees, used for solar position and forecasts. */
interface StationLocation {
  latitude: number;
  longitude: number;
}

/** Station protocol metric keys mapped to numeric readings; absent measurements remain undefined. */
type Measurements = Record<string, number | undefined>;
/** Display label and unit suffix, including any space needed before the unit. */
type MetricLabel = [label: string, unit: string];
/** Protocol key followed by its default display label and unit suffix. */
type MetricDefinition = [key: string, ...label: MetricLabel];
/** Station-calendar periods supported by the server high/low summary. */
type TemperaturePeriod = 'today' | 'yesterday' | 'week' | 'month' | 'year';

/** Measurements at a Unix timestamp in seconds, optionally carrying an estimated rain rate. */
interface ChartReading {
  time: number;
  metrics: Measurements;
  /** True when the rain rate was derived from the preceding hour rather than reported directly. */
  rainRateEstimated?: boolean;
}

/** Station observation with its separate server receipt time in Unix seconds. */
interface WeatherReading extends ChartReading {
  received: number;
}

/** Lightweight current-reading response, shared settings, and server freshness thresholds. */
interface CurrentWeather {
  location?: StationLocation | null;
  /** Astronomical daylight at the station; absent or null when its location is unavailable. */
  isDaytime?: boolean | null;
  stationModel?: string;
  latest: WeatherReading | null;
  sensorNames: Record<string, string>;
  /** Server reference time in Unix seconds used to evaluate reading freshness. */
  until: number;
  /** Maximum tolerated age or reporting gap in seconds. */
  staleAfterSeconds: number;
  uploadIntervalSeconds: number;
}

/** Archive-wide metric discovery and station-calendar rainfall and temperature summaries. */
interface WeatherSummary {
  archiveStatistics?: { days: number; entries: number };
  rainfallTotals: { week: number | null; month: number | null; year: number | null };
  temperatureRanges: Record<string, Partial<Record<TemperaturePeriod, { high: number; low: number; highDate?: string; lowDate?: string }>>>;
  metricKeys: string[];
}

/** Current readings enriched with summary fields as the independent summary request completes. */
type DashboardWeather = CurrentWeather & Partial<WeatherSummary>;

/** History response with sampling and freshness intervals in seconds and the requested range in hours. */
interface WeatherData {
  history: ChartReading[];
  /** Server sampling interval in seconds; zero indicates unsampled history. */
  bucketSeconds: number;
  staleAfterSeconds: number;
  hours: number;
  until: number;
}


/** Widget definition linking a primary metric to detail readings, accent color, and optional instrument. */
interface WeatherTile {
  title: string;
  key: string;
  detail: string[];
  color: string;
  graphic?: 'compass' | 'rain' | 'pressure' | 'humidity' | 'uv';
}

/** Finite measurement paired with its Unix timestamp in seconds. */
interface ChartPoint {
  time: number;
  value: number;
}

/** Value-to-pixel scale and tick presentation shared by series with matching units. */
interface ChartAxis {
  ticks: number[];
  format: (value: number) => string;
  color: string;
  width: number;
  y: (value: number) => number;
}

/** Finite samples, extrema, and display metadata for one history series. */
interface ChartSeriesData {
  key: string;
  label: string;
  unit: string;
  points: ChartPoint[];
  low: number;
  high: number;
  color: string;
}

/** History series attached to its computed vertical axis. */
interface ChartSeries extends ChartSeriesData {
  axis: ChartAxis;
}

/** Rendered chart geometry in CSS pixels and samples used by pointer and keyboard selection. */
interface ChartPlot {
  points: ChartReading[];
  series: ChartSeries[];
  x: (time: number) => number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  key: string;
  hours: number;
}

/**
 * Resolve a required dashboard element, failing early when markup and script disagree.
 * @param selector - CSS selector resolved within the supplied parent.
 * @param parent - Search root; defaults to the document.
 * @throws When the selector has no matching element.
 */
function requiredElement<T extends Element>(selector: string, parent: ParentNode = document): T {
  const found = parent.querySelector<T>(selector);
  if (!found) {
    throw new Error('Missing dashboard element: ' + selector);
  }
  return found;
}

/** Narrow unknown input to a finite number, excluding NaN and infinities. */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Identify fetch cancellation so superseded requests do not display an error. */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/**
 * Extract finite samples for one metric without filling missing observations.
 * @param readings - History readings in chronological order.
 * @param key - Station protocol metric key.
 * @returns Samples retaining their original Unix timestamps in seconds.
 */
function plottedMeasurements(readings: ChartReading[], key: string): ChartPoint[] {
  return readings.flatMap(reading => {
    const value = reading.metrics[key];
    return isFiniteNumber(value) ? [{ time: reading.time, value }] : [];
  });
}

// Locally bundled Bootstrap 6 APIs used by this dashboard.
/** Subset of the locally bundled Bootstrap datepicker API used by the history calendar. */
interface BootstrapDatepicker {
  getSelectedDates(): string[];
  setSelectedDates(dates: string[]): void;
  dispose(): void;
}
declare const bootstrap: {
  Datepicker: new (element: HTMLElement, options: Record<string, unknown>) => BootstrapDatepicker;
  Dialog: new (element: HTMLDialogElement, options: { backdrop: string }) => { show(): Promise<void>; hide(): Promise<void> };
  Tooltip: new (element: HTMLElement, options: { title: () => string }) => unknown;
};
// The local Canvas Gauges script owns drawing, high-DPI rendering and needle animation.
/** Subset of Canvas Gauges used to draw and update persistent instrument instances. */
interface CanvasRadialGauge {
  draw(): CanvasRadialGauge;
  update(options: Record<string, unknown>): CanvasRadialGauge;
}
declare const RadialGauge: new (options: Record<string, unknown>) => CanvasRadialGauge;