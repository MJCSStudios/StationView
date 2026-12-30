/** @file Measurement discovery, dashboard cards, instruments, and independent widget trends. */

const additionalMetrics: Record<string, MetricLabel | undefined> = {
  dewptf: ['Dew point', '°F'], feelslike: ['Feels like', '°F'], windchillf: ['Wind chill', '°F'],
  maxdailygust: ['Peak gust today', ' mph'], baromabsin: ['Absolute pressure', ' inHg'],
  hourlyrainin: ['Rain this hour', ' in'], eventrainin: ['Event rain', ' in'],
  weeklyrainin: ['Rain this week', ' in'], monthlyrainin: ['Rain this month', ' in'],
  yearlyrainin: ['Rain this year', ' in'],
  dewptinf: ['Indoor dew point', '°F'], feelslikein: ['Indoor feels like', '°F'],
  dewpt1f: ['Sensor 1 dew point', '°F'], heatindex1f: ['Sensor 1 heat index', '°F'],
  rainratein: ['Rain rate', ' in/hr'], rainin: ['Reported rain', ' in'],
  battout: ['Outdoor battery (reported)', ''], battin: ['Indoor battery (reported)', '']
};

/** Register supported metrics found in current readings, archive keys, or calendar rainfall totals. */
function discoverWeatherMetrics(data: DashboardWeather) {
  const available = new Set<string>();
  if (data.rainfallTotals) {
    if (isFiniteNumber(data.rainfallTotals.week)) available.add('weeklyrainin');
    if (isFiniteNumber(data.rainfallTotals.month)) available.add('monthlyrainin');
    if (isFiniteNumber(data.rainfallTotals.year)) available.add('yearlyrainin');
  }
  for (const key of data.metricKeys ?? []) available.add(key);
  for (const key of Object.keys(data.latest?.metrics ?? {})) available.add(key);
  const known = new Set(metrics.map(([key]) => key));
  for (const key of [...available].sort()) {
    if (known.has(key)) continue;
    let definition = additionalMetrics[key];
    const sensor = /^(temp|humidity|batt)([0-9]+)f?$/.exec(key);
    if (!definition && sensor) {
      const labels: Record<string, MetricLabel> = { temp: ['Temperature', '°F'], humidity: ['Humidity', '%'], batt: ['Battery (reported)', ''] };
      const [label, unit] = labels[sensor[1]];
      definition = ['Sensor ' + sensor[2] + ' ' + label.toLowerCase(), unit];
    }
    if (!definition) continue;
    const entry: MetricDefinition = [key, ...definition];
    metrics.push(entry);
    registerMeasurement(entry);
  }
}

const visualGroups: WeatherTile[] = [
  { title: 'Outdoor temperature', key: 'tempf', detail: ['dewptf', 'feelslike', 'windchillf', 'humidity'], color: '#ffc28a' },
  { title: 'Wind', key: 'windspeedmph', detail: ['windgustmph', 'maxdailygust', 'winddir'], color: '#b1e1ff', graphic: 'compass' },
  { title: 'Humidity', key: 'humidity', detail: ['dewptf'], color: '#91cce0', graphic: 'humidity' },
  { title: 'Pressure', key: 'baromrelin', detail: ['baromabsin'], color: '#d5bcff', graphic: 'pressure' },
  { title: 'Rainfall', key: 'dailyrainin', detail: ['hourlyrainin', 'eventrainin', 'weeklyrainin', 'monthlyrainin', 'yearlyrainin', 'rainratein', 'rainin'], color: '#80cef8', graphic: 'rain' },
  { title: 'Indoor conditions', key: 'tempinf', detail: ['humidityin', 'dewptinf', 'feelslikein', 'battin'], color: '#9cdded' },
  { title: 'UV index', key: 'uv', detail: [], color: '#f9cf8d', graphic: 'uv' },
  { title: 'Solar radiation', key: 'solarradiation', detail: [], color: '#f5e5a2' }
];
const visualPanel = requiredElement<HTMLElement>('#visual-conditions');
const viewButtons = document.querySelectorAll<HTMLButtonElement>('[data-weather-view]');
/** Dashboard card presentation, with instruments in graphical mode and fewer details in compact mode. */
type WeatherView = 'graphical' | 'compact';
let activeView: WeatherView = 'graphical';
try {
  if (localStorage.getItem('weather-view') === 'compact') activeView = 'compact';
} catch {
  // The view still works when browser storage is unavailable.
}

/** Apply the chosen card presentation and request independent trends when graphical mode is active. */
function selectWeatherView(view: WeatherView) {
  activeView = view;
  visualPanel.dataset.weatherView = view;
  for (const button of viewButtons)
    button.setAttribute('aria-pressed', String(button.dataset.weatherView === view));
  renderVisualConditions();
  if (view === 'graphical') {
    if (weather && !pendingWidgets) void refreshWidgetHistory();
  }
}

/** Create a typed HTML element with optional classes and literal text content. */
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', content?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

/** Format a finite reading to at most one decimal place with its unit, or an em dash when missing. */
function readingText(key: string, value: number | undefined) {
  const unit = metrics.find(([name]) => name === key)?.[2] ?? additionalMetrics[key]?.[1] ?? '';
  return isFiniteNumber(value) ? number.format(value) + unit : '—';
}

const widgetRange = requiredElement<HTMLSelectElement>('#widget-range');
let widgetWeather: WeatherData | undefined;
let pendingWidgets: AbortController | null = null;

/** Restore a valid saved trend range and reload trends independently of the main chart range. */
function setupWidgetRange() {
  try {
    const savedRange = localStorage.getItem('widget-range');
    if (savedRange !== null && [...widgetRange.options].some(option => option.value === savedRange))
      widgetRange.value = savedRange;
  } catch {
    // A browser that blocks storage can still change the range for this visit.
  }

  widgetRange.addEventListener('change', () => {
    try { localStorage.setItem('widget-range', widgetRange.value); } catch {}
    widgetWeather = undefined;
    renderVisualConditions();
    refreshWidgetHistory();
  });
}

/** Find discovered numbered temperature, humidity, and battery metrics eligible for extra widgets. */
function extraWidgetMetrics(): MetricDefinition[] {
  return metrics.filter(([key]) => /^(temp[0-9]+f|humidity[0-9]+|batt[0-9]+)$/.test(key));
}

const bedroomTile: WeatherTile = {
  title: 'Sensor 1 conditions',
  key: 'temp1f',
  detail: ['humidity1', 'dewpt1f', 'heatindex1f'],
  color: '#b1e1ff'
};

/** Combine standard widgets with discovered channels, consolidating sensor 1 into a conditions card. */
function allWeatherTiles(): WeatherTile[] {
  const bedroomKeys = new Set([bedroomTile.key, ...bedroomTile.detail, 'batt1']);
  const extras: WeatherTile[] = extraWidgetMetrics()
    .filter(([key]) => !bedroomKeys.has(key))
    .map(([key, title]) => ({ key, title, detail: [], color: '#b1e1ff' }));

  if (metrics.some(([key]) => bedroomKeys.has(key))) {
    extras.unshift(bedroomTile);
  }
  return [...visualGroups, ...extras];
}

/** Apply browser ordering and visibility preferences to the complete widget list. */
function visibleWeatherTiles(): WeatherTile[] {
  return orderWeatherTiles(allWeatherTiles()).filter(group => !hiddenWidgetKeys.has(group.key));
}

/**
 * Fetch history only for visible trend widgets, ignoring superseded responses.
 * @returns Whether no fetch was needed or the active trend request completed successfully.
 */
async function refreshWidgetHistory(): Promise<boolean> {
  if (activeView !== 'graphical') return true;
  pendingWidgets?.abort();
  const keys = visibleWeatherTiles().filter(group => !group.graphic).map(group => group.key);
  if (!keys.length) {
    pendingWidgets = null;
    widgetWeather = undefined;
    return true;
  }
  const request = new AbortController();
  pendingWidgets = request;
  const hours = Number(widgetRange.value);
  try {
    const data = await fetchWeatherHistory(hours, keys, request.signal);
    if (pendingWidgets !== request) return false;
    widgetWeather = data;
    renderVisualConditions();
  } catch (error) {
    if (!isAbortError(error)) console.warn('Could not refresh widget trends.', error);
    return false;
  } finally {
    if (pendingWidgets === request) pendingWidgets = null;
  }
  return true;
}


/**
 * Average widget trends into 60 time buckets, preserving gaps in station reporting.
 * @param points - Finite samples in chronological order, with timestamps in Unix seconds.
 * @param start - Start of the requested window in Unix seconds.
 * @param duration - Window length in seconds.
 * @param maxGap - Largest reporting interval in seconds that may remain connected.
 * @returns Averaged samples marked where a new trace segment must begin.
 */
function widgetTrendPoints(points: ChartPoint[], start: number, duration: number, maxGap: number) {
  const averaged: (ChartPoint & { breakBefore: boolean })[] = [];
  // A fixed number of time buckets keeps the small trend legible as its selected range grows.
  const bucketSeconds = Math.max(1, duration / 60);
  let bucket = -Infinity;
  let sum = 0;
  let timeSum = 0;
  let count = 0;
  let breakBefore = true;
  let previous: ChartPoint | undefined;
  // Average time along with value so uneven upload cadence does not pin samples to bucket edges.
  /** Emit the current segment average and reset its accumulators without discarding gap state. */
  function flush() {
    if (count) {
      averaged.push({ time: timeSum / count, value: sum / count, breakBefore });
    }
    sum = 0;
    timeSum = 0;
    count = 0;
  }
  for (const point of points) {
    const nextBucket = Math.floor((point.time - start) / bucketSeconds);
    // Split a bucket at a reporting gap so averaging preserves the break in the trace.
    const gap = previous !== undefined && point.time - previous.time > maxGap;
    if (nextBucket !== bucket || gap) {
      flush();
      breakBefore = previous === undefined || gap;
      bucket = nextBucket;
    }
    sum += point.value;
    timeSum += point.time;
    count++;
    previous = point;
  }
  flush();
  return averaged;
}
/** Draw a time-bucketed widget trend, retaining reporting gaps and centering constant values. */
function drawTrace(canvas: HTMLCanvasElement, key: string, { history, until, hours, staleAfterSeconds, bucketSeconds }: WeatherData) {
  const start = until - hours * 3600;
  const duration = hours * 3600;
  // Historical imports and server buckets can be farther apart than live uploads.
  const maxGap = Math.max(staleAfterSeconds, (bucketSeconds ?? 0) * 2, duration / 60);
  const points = widgetTrendPoints(plottedMeasurements(history, key), start, duration, maxGap);
  if (!points.length) return;
  let low = Infinity;
  let high = -Infinity;
  for (const point of points) {
    low = Math.min(low, point.value);
    high = Math.max(high, point.value);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const width = canvas.width;
  const height = canvas.height;

  const end = Math.max(until, points[points.length - 1].time);
  ctx.strokeStyle = ctx.fillStyle = canvas.style.color;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  let previous: ChartPoint | undefined;
  for (const point of points) {
    const x = 4 + (width - 8) * Math.max(0, (point.time - start) / (end - start));
    const y = high === low ? height / 2 : height - 6 - (height - 12) * (point.value - low) / (high - low);
    if (previous && !point.breakBefore) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);

    previous = point;
  }
  ctx.stroke();
}

let pressureDial: { canvas: HTMLCanvasElement; gauge: CanvasRadialGauge } | undefined;

/** Reuse one real gauge instance across widget redraws, avoiding leaked animation listeners. */
function makePressureGauge(value: number | undefined): HTMLElement {
  const holder = element('div', 'pressure-dial');
  if (!pressureDial) {
    const canvas = element('canvas', 'pressure-gauge');
    const gauge = new RadialGauge({
      renderTo: canvas, width: 220, height: 220,
      minValue: 28, maxValue: 32, value: 30, needle: false,
      startAngle: 45, ticksAngle: 270,
      majorTicks: ['28', '29', '30', '31', '32'], minorTicks: 5,
      strokeTicks: false, highlights: [], borders: false, borderShadowWidth: 0,
      colorPlate: '#22262a', colorMajorTicks: '#dbe4eb', colorMinorTicks: '#89969f',
      colorNumbers: '#dbe4eb', colorUnits: '#aebcc6',
      colorNeedle: '#d5bcff', colorNeedleEnd: '#9b80c3',
      colorNeedleCircleOuter: '#d5bcff', colorNeedleCircleOuterEnd: '#9b80c3',
      needleType: 'arrow', needleWidth: 2, needleStart: 0, needleEnd: 82,
      needleCircleSize: 6, needleCircleOuter: true, needleCircleInner: false,
      needleShadow: false, valueBox: false, units: 'inHg',
      fontNumbers: 'Segoe UI', fontUnits: 'Segoe UI', fontNumbersSize: 22,
      fontUnitsSize: 18, fontNumbersWeight: 'normal', fontUnitsWeight: 'normal',
      numbersMargin: 3, animation: false, animationDuration: 450, animationRule: 'linear'
    }).draw();
    pressureDial = { canvas, gauge };
  }
  const available = isFiniteNumber(value);
  // Missing data has no needle; keep the real numeric reading outside the dial.
  pressureDial.gauge.update({
    needle: available, value: available ? value : 30,
    animation: !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  });
  pressureDial.canvas.setAttribute('role', 'img');
  pressureDial.canvas.setAttribute('aria-label', 'Relative pressure: ' + readingText('baromrelin', value));
  holder.append(pressureDial.canvas);
  return holder;
}
let windDial: { canvas: HTMLCanvasElement; gauge: CanvasRadialGauge } | undefined;

/** Point toward the reported wind source, with north at zero and wraparound animation. */
function makeWindGauge(direction: number | undefined): HTMLElement {
  const holder = element('div', 'wind-compass');
  if (!windDial) {
    const canvas = element('canvas', 'wind-direction-gauge');
    const gauge = new RadialGauge({
      renderTo: canvas, width: 220, height: 220,
      minValue: 0, maxValue: 360, value: 0, needle: false,
      startAngle: 180, ticksAngle: 360, useMinPath: true,
      majorTicks: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'N'],
      minorTicks: 5, strokeTicks: false, highlights: [],
      borders: false, borderShadowWidth: 0, colorPlate: '#22262a',
      colorMajorTicks: '#dbe4eb', colorMinorTicks: '#89969f', colorNumbers: '#dbe4eb',
      colorNeedle: '#b1e1ff', colorNeedleEnd: '#529fb9',
      colorNeedleCircleOuter: '#b1e1ff', colorNeedleCircleOuterEnd: '#529fb9',
      needleType: 'arrow', needleWidth: 3, needleStart: 10, needleEnd: 80,
      needleCircleSize: 5, needleCircleOuter: true, needleCircleInner: false,
      needleShadow: false, valueBox: false, units: '',
      fontNumbers: 'Segoe UI', fontNumbersSize: 22, fontNumbersWeight: 'normal',
      numbersMargin: 3, animation: false, animationDuration: 450, animationRule: 'linear'
    }).draw();
    windDial = { canvas, gauge };
  }
  const available = isFiniteNumber(direction);
  windDial.gauge.update({
    needle: available, value: available ? ((direction % 360) + 360) % 360 : 0,
    animation: !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  });
  windDial.canvas.setAttribute('role', 'img');
  windDial.canvas.setAttribute('aria-label', 'Wind from ' + readingText('winddir', direction));
  holder.append(windDial.canvas);
  return holder;
}
/** Build the widget instrument or trend with visual bounds that preserve the displayed numeric reading. */
function makeInstrument(group: WeatherTile, values: Measurements) {
  const value = values[group.key];
  if (group.graphic === 'compass') return makeWindGauge(values.winddir);

  if (group.graphic === 'rain') {
    const columns = element('div', 'rain-columns');
    const readings = [['hourlyrainin', 'Hour'], ['dailyrainin', 'Day'], ['eventrainin', 'Event']];
    const maximum = Math.max(1, ...readings.map(([key]) => values[key] ?? 0));
    for (const [key, label] of readings) {
      const amount = values[key];
      const column = element('div', 'rain-column');
      const track = element('div', 'rain-track');
      const fill = element('div', 'rain-fill');
      fill.style.height = (isFiniteNumber(amount) ? Math.max(0, amount) / maximum * 100 : 0) + '%';
      track.append(fill);
      track.setAttribute('aria-hidden', 'true');
      column.append(track, element('strong', '', readingText(key, amount)), element('span', '', label));
      columns.append(column);
    }
    return columns;
  }

  if (group.graphic === 'pressure') return makePressureGauge(value);
  const scales = { humidity: [0, 100], uv: [0, 16] };
  if (!group.graphic) {
    const trace = element('canvas', 'tile-trace');
    trace.width = 360;
    trace.height = 72;
    trace.style.color = group.color;
    trace.setAttribute('aria-hidden', 'true');
    if (widgetWeather) drawTrace(trace, group.key, widgetWeather);
    return trace;
  }

  const [min, max] = scales[group.graphic];
  const scale = element('div', 'instrument-scale');
  const track = element('div', 'instrument-track ' + group.graphic);
  // SVG keeps the small instruments crisp without allocating another canvas gauge.
  const level = Math.min(max, Math.max(min, Number(value) || 0));
  if (group.graphic === 'humidity') {
    track.innerHTML = `<svg viewBox="0 0 200 130"><path class="gauge-track" d="M20 100 A80 80 0 0 1 180 100"/><path class="gauge-fill" d="M20 100 A80 80 0 0 1 180 100" pathLength="100" stroke-dasharray="${level} 100"/><g class="gauge-labels"><text x="38" y="105">0</text><text x="56" y="66">25</text><text x="100" y="47">50</text><text x="144" y="66">75</text><text x="160" y="105">100</text></g></svg>`;
  } else {
    track.innerHTML = `<svg viewBox="0 0 320 95"><rect x="10" y="42" width="56.25" height="15" fill="#68ab66"/><rect x="66.25" y="42" width="56.25" height="15" fill="#e9c649"/><rect x="122.5" y="42" width="37.5" height="15" fill="#e18a40"/><rect x="160" y="42" width="56.25" height="15" fill="#d95b5e"/><rect x="216.25" y="42" width="93.75" height="15" fill="#a47ac5"/><g class="gauge-labels"><text x="10" y="79">0</text><text x="66.25" y="79">3</text><text x="122.5" y="79">6</text><text x="160" y="79">8</text><text x="216.25" y="79">11+</text></g></svg>`;
  }
  if (isFiniteNumber(value)) {
    track.style.setProperty('--level', String(value));
    const marker = element('span', 'instrument-marker');
    marker.style.left = (Math.min(1, Math.max(0, (value - min) / (max - min))) * 100) + '%';
    track.append(marker);
    // Missing readings have no pointer; finite readings are clamped only visually.
    const svg = track.querySelector('svg')!;
    const pointer = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pointer.setAttribute('class', 'gauge-pointer');
    pointer.setAttribute('d', 'M-6 0 H6 L0 8Z');
    pointer.setAttribute('transform', `translate(${10 + level / 16 * 300} 28)`);
    if (group.graphic === 'uv') {
      svg.append(pointer);
      const categories = ['Low', 'Moderate', 'High', 'Very high', 'Extreme'];
      scale.append(element('div', 'uv-category', categories[[3, 6, 8, 11].filter(limit => level >= limit).length]));
    }
  }
  track.setAttribute('aria-hidden', 'true');
  const ticks = element('div', 'instrument-ticks');
  const minLabel = group.graphic === 'humidity' ? '0%' : String(min);
  const maxLabel = group.graphic === 'humidity' ? '100%' : '11+';
  ticks.append(element('span', '', minLabel), element('span', '', maxLabel));
  scale.append(track, ticks);
  return scale;
}

/**
 * Resolve calendar rainfall from database summaries and other metrics from the latest upload.
 * @param key - Station protocol metric key.
 * @param data - Snapshot to inspect; defaults to the current dashboard state.
 */
function currentWeatherMetric(key: string, data = weather): number | undefined {
  const totals = data?.rainfallTotals;
  // Calendar totals come only from the archive so console resets cannot override them.
  switch (key) {
    case 'weeklyrainin': return totals?.week ?? undefined;
    case 'monthlyrainin': return totals?.month ?? undefined;
    case 'yearlyrainin': return totals?.year ?? undefined;
    default: return data?.latest?.metrics[key];
  }
}

/** Create a decorative, scalable icon for the widget's measurement. */
function widgetIcon(key: string): SVGSVGElement {
  const paths: Record<string, string> = {
    windspeedmph: 'M3 8h12a3 3 0 1 0-3-3 M3 12h16a3 3 0 1 1-3 3 M3 16h5a3 3 0 1 1-3 3',
    dailyrainin: 'M7 14a4 4 0 1 1 0-8 6 6 0 0 1 11 1 3.5 3.5 0 0 1 0 7 M8 17l-1 3 M13 17l-1 3 M18 17l-1 3',
    baromrelin: 'M4 18a9 9 0 1 1 16 0 M12 4v2 M5 10l2 1 M19 10l-2 1 M12 14l4-6 M8 20h8',
    uv: 'M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
    solarradiation: 'M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2 M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0'
  };
  const path = key.startsWith('humidity')
    ? 'M12 3C10 7 5 11 5 15a7 7 0 0 0 14 0c0-4-5-8-7-12 M9 15a3 3 0 0 0 3 3'
    : key.startsWith('batt')
      ? 'M3 7h16v10H3z M21 10v4 M6 10v4 M9 10v4'
      : paths[key] ?? 'M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0 M12 7v10';
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('focusable', 'false');
  icon.classList.add('widget-icon');
  const drawing = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  drawing.setAttribute('d', path);
  icon.append(drawing);
  return icon;
}
/** Render one measurement section with its existing instrument and history action. */
function renderMeasurementTile(group: WeatherTile, values: Measurements): HTMLElement {
    const tile = element('article', 'weather-tile card');
    tile.style.setProperty('--accent', group.color);
    tile.dataset.widgetKey = group.key;
    const title = displayedMetricLabel(group.key, group.title);
    const heading = element('h3');
    // Prioritize an active rain rate while retaining the daily accumulation in the bars/details.
    const showingRainRate = group.key === 'dailyrainin' && isFiniteNumber(values.rainratein) && values.rainratein > 0;
    const readingKey = showingRainRate ? 'rainratein' : group.key;
    const measurement = element('p', 'tile-value', readingText(readingKey, values[readingKey]));
    tile.append(heading);
    const summary = element('div', 'tile-summary');
    measurement.id = group.key;
    // Keep units readable without making them compete with the main numeric value.
    const value = values[readingKey];
    if (isFiniteNumber(value)) {
      const formatted = showingRainRate && value < .05 ? '<0.1' : number.format(value);
      measurement.replaceChildren(element('span', 'reading-number', formatted),
        element('small', 'reading-unit', readingText(readingKey, value).slice(number.format(value).length)));
    }
    summary.append(measurement);
    // Both views share values, grouping, and history links. Graphical view adds the instrument.
    if (activeView === 'graphical') {
      summary.append(makeInstrument(group, values));
    }
    tile.append(summary);
    if (showingRainRate) {
      measurement.setAttribute('aria-label', 'Rain rate ' + measurement.textContent);
      summary.append(element('span', 'rain-rate-caption', weather?.latest?.rainRateEstimated ? 'Rain rate (1-hour average)' : 'Current rain rate'));
    }

    const details = element('dl', 'tile-details');
    if (showingRainRate && activeView === 'compact') {
      const daily = element('div');
      daily.append(element('dt', '', 'Rain today'), element('dd', '', readingText('dailyrainin', values.dailyrainin)));
      details.append(daily);
    }
    for (const key of group.detail) {
      const value = currentWeatherMetric(key);
      if (!isFiniteNumber(value) || (activeView === 'compact' && key.startsWith('batt'))) continue;
      if (activeView === 'graphical' && group.graphic === 'rain' && ['hourlyrainin', 'eventrainin'].includes(key)) continue;
      const label = key === 'rainratein' && weather?.latest?.rainRateEstimated
      ? 'Rate (1-hour avg.)' : displayedMetricLabel(key, metrics.find(([name]) => name === key)?.[1] ?? key);
      const pair = element('div');
      pair.append(element('dt', '', label), element('dd', '', readingText(key, value)));
      if (key === 'humidity') {
        const humidityHistory = element('button', 'humidity-history', readingText(key, value));
        humidityHistory.type = 'button';
        humidityHistory.dataset.metric = key;
        humidityHistory.setAttribute('aria-label', 'View humidity history');
        humidityHistory.addEventListener('click', () => {
          metric.value = key;
          void refreshChart();
          metric.focus();
        });
        pair.querySelector('dd')!.replaceChildren(humidityHistory);
      }
      details.append(pair);
    }
    if (details.childElementCount) tile.append(details);
    if (group.key === 'tempf') {
      tile.classList.add('outdoor-hero');
      // Reuse the existing independently sampled trend; keep the main chart range separate.
      if (activeView === 'graphical') {
        const condition = element('div', 'hero-condition');
        const logo = requiredElement<HTMLImageElement>('#condition-logo');
        const icon = element('img', 'hero-condition-icon');
        icon.src = logo.src;
        icon.alt = '';
        condition.append(icon, element('span', 'hero-condition-label', logo.alt));
        tile.append(condition);
      }
      const range = weather?.temperatureRanges?.tempf?.today;
      if (range) {
        const highLow = element('div', 'hero-high-low');
        highLow.append(element('span', '', 'Low ' + readingText('tempf', range.low)),
          element('span', '', 'High ' + readingText('tempf', range.high)));
        tile.append(highLow);
      }
    }
    const button = element('button', 'widget-title');
    button.append(widgetIcon(group.key), element('span', '', title));
    button.type = 'button';
    button.dataset.metric = group.key;
    button.setAttribute('aria-label', 'View history for ' + title);
    button.addEventListener('click', () => {
      metric.value = group.key;
      void refreshChart();
      metric.focus();
    });
    heading.append(button);
    return tile;
}
/** Rebuild visible cards in their outdoor and indoor groups while preserving history-button focus. */
function renderVisualConditions() {
  const layout = orderWeatherTiles(allWeatherTiles());
  renderWidgetLayout(layout);

  const values = weather?.latest?.metrics ?? {};
  const focused = document.activeElement;
  const previousFocus = focused instanceof HTMLElement && visualPanel.contains(focused) ? focused.dataset.metric : undefined;
  const fragment = document.createDocumentFragment();
  const visible = layout.filter(group => !hiddenWidgetKeys.has(group.key) && (activeView === 'graphical' || !group.key.startsWith('batt')));
  if (!visible.length) fragment.append(element('p', 'widgets-empty', 'All widgets are hidden.'));
  for (const group of visible) {
    const tile = renderMeasurementTile(group, values);
    const groupKey = weatherTileGroup(group.key);
    if (groupKey === 'rooms') {
      tile.classList.add('room-condition-card');
      let rooms = fragment.querySelector<HTMLElement>('.room-widgets');
      if (!rooms) {
        rooms = element('section', 'room-widgets indoor-group');
        rooms.append(element('h3', 'widget-group-title', 'Indoor'), element('div', 'indoor-grid'));
        fragment.append(rooms);
      }
      rooms.querySelector('.indoor-grid')!.append(tile);
      highlightWeatherTile(tile, group);
      continue;
    }
    let container = fragment.querySelector<HTMLElement>('[data-condition-group="' + groupKey + '"]');
    if (!container) {
      container = element('section', 'widget-group');
      container.dataset.conditionGroup = groupKey;
      container.append(element('h3', 'widget-group-title', 'Outdoor'));
      const grid = element('div', 'widget-group-grid');
      if (groupKey === 'outdoor') {
        grid.style.setProperty('--group-columns', String(outdoorGridColumns));
      }
      container.append(grid);
      fragment.append(container);
    }
    container.querySelector('.widget-group-grid')!.append(tile);
    highlightWeatherTile(tile, group);
  }
  visualPanel.replaceChildren(fragment);
  if (previousFocus) visualPanel.querySelector<HTMLElement>('[data-metric="' + previousFocus + '"]')?.focus({ preventScroll: true });
}

/** Initialize layout and trend preferences, wire view controls, and apply the saved presentation. */
function setupWeatherViews() {
  setupWidgetLayout();
  setupWidgetRange();
  for (const button of viewButtons) {
    button.addEventListener('click', () => {
      const view = button.dataset.weatherView;
      if (view !== 'graphical' && view !== 'compact') return;
      selectWeatherView(view);
      try { localStorage.setItem('weather-view', activeView); } catch {
        // The current selection still applies.
      }
    });
  }
  selectWeatherView(activeView);
}
