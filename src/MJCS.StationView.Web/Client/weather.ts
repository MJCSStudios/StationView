/** @file Dashboard startup, polling coordination, and interactive history chart rendering. */

const metrics: MetricDefinition[] = [
  ['tempf', 'Outdoor temperature', '°F'], ['humidity', 'Outdoor humidity', '%'],
  ['windspeedmph', 'Wind speed', ' mph'], ['windgustmph', 'Wind gust', ' mph'],
  ['winddir', 'Wind direction', '°'], ['dailyrainin', 'Rain today', ' in'],
  ['baromrelin', 'Relative pressure', ' inHg'], ['tempinf', 'Indoor temperature', '°F'],
  ['humidityin', 'Indoor humidity', '%'], ['uv', 'UV index', ''],
  ['solarradiation', 'Solar radiation', ' W/m²']
];

const metric = requiredElement<HTMLSelectElement>('#metric');
const range = requiredElement<HTMLSelectElement>('#range');
const stationStatus = requiredElement<HTMLElement>('#status');
const summary = requiredElement<HTMLElement>('#chart-summary');
const canvas = requiredElement<HTMLCanvasElement>('#chart');
const chartStage = requiredElement<HTMLDivElement>('.chart-stage');
const chartMarker = requiredElement<HTMLElement>('#chart-marker');

const chartTooltip = requiredElement<HTMLElement>('#chart-tooltip');
const chartTime = requiredElement<HTMLTimeElement>('time', chartTooltip);

const chartAnnouncement = requiredElement<HTMLElement>('#chart-announcement');
const chartClock = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short'
});
let chartPlot: ChartPlot | null = null;
let chartPointer: Pick<PointerEvent, 'clientX' | 'clientY'> | null = null;
let chartSelection: number | null = null;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const headerTimeFormat = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric', minute: '2-digit', second: '2-digit'
});
const headerDateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
});

/** Keep the local wall clock ticking even while weather polling is paused. */
function updateHeaderClock(now = new Date()): void {
  const time = requiredElement<HTMLTimeElement>('#header-clock-time');
  time.dateTime = now.toISOString();
  time.textContent = headerTimeFormat.format(now);
  requiredElement<HTMLElement>('#header-clock-date').textContent = headerDateFormat.format(now);
}
const shortClock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
let weather: DashboardWeather | undefined;
let overview: WeatherSummary | undefined;
let nextSummaryAt = 0;
let summaryPending = false;
let historyWeather: WeatherData | undefined;
let historyMetric: string | undefined;
let pendingHistory: AbortController | null = null;
let pending: AbortController | null = null;

const measurementOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Classify a metric for the grouped history selector and additional table columns. */
function measurementCategory(key: string): string {
  const sensor = sensorForMetric(key);
  if (sensor === 'indoor') return 'Indoor';
  if (sensor === 'outdoor') return 'Outdoor';
  if (sensor?.startsWith('channel-')) return 'Additional sensors';
  if (key.startsWith('barom')) return 'Pressure';
  if (key.includes('rain')) return 'Rainfall';
  if (key === 'uv' || key === 'solarradiation') return 'Solar';
  if (key.startsWith('wind') || key === 'maxdailygust') return 'Wind';
  return 'Other';
}

/** Compare displayed labels naturally, using protocol keys to break label ties. */
function compareMeasurementOptions(a: HTMLOptionElement, b: HTMLOptionElement): number {
  return measurementOrder.compare(a.text, b.text) || measurementOrder.compare(a.value, b.value);
}

/** Insert a selectable metric in sorted category order, omitting secondary grouped-series entries. */
function addMeasurementOption(key: string, label: string) {
  if (historyGroups.some(group => group.keys.slice(1).includes(key))) return;

  const category = measurementCategory(key);
  const groups = Array.from(metric.querySelectorAll('optgroup'));
  let parent = groups.find(group => group.label === category);
  if (!parent) {
    parent = document.createElement('optgroup');
    parent.label = category;
    const next = groups.find(group => measurementOrder.compare(category, group.label) < 0);
    metric.insertBefore(parent, next ?? null);
  }

  const option = new Option(historyOptionLabel(key, label), key);
  option.id = 'metric-' + key;
  const next = Array.from(parent.querySelectorAll('option')).find(item => compareMeasurementOptions(option, item) < 0);
  parent.insertBefore(option, next ?? null);
}

/** Resort renamed options within their categories without changing the selected metric. */
function sortMeasurementOptions() {
  const selected = metric.value;
  for (const group of metric.querySelectorAll('optgroup')) {
    const options = Array.from(group.querySelectorAll('option'));
    const sorted = [...options].sort(compareMeasurementOptions);
    if (sorted.some((option, index) => option !== options[index])) {
      group.append(...sorted);
    }
  }
  metric.value = selected;
}


/** Add a metric definition to the history selector using its grouped or custom display label. */
function registerMeasurement([key, label]: MetricDefinition) {
  addMeasurementOption(key, label);
}
const historyGroups = [
  { title: 'Outdoor temperature, feels like & dew point', keys: ['tempf', 'feelslike', 'dewptf'] },
  { title: 'Indoor temperature, feels like & dew point', keys: ['tempinf', 'feelslikein', 'dewptinf'] },
  { title: 'Sensor 1 temperature, heat index & dew point', keys: ['temp1f', 'heatindex1f', 'dewpt1f'] },
  { title: 'Absolute & relative pressure', keys: ['baromrelin', 'baromabsin'] },
  { title: 'Wind speed & gust', keys: ['windspeedmph', 'windgustmph'] },
  { title: 'Daily rain & rain rate', keys: ['dailyrainin', 'rainratein'] }
];
const chartColors = ['#87dcef', '#ffc28a', '#b5e9ac'];
const chartLegend = requiredElement<HTMLUListElement>('#chart-legend');
const tooltipValues = requiredElement<HTMLUListElement>('ul', chartTooltip);

/** Resolve the selector label for a grouped history series and apply any custom sensor name. */
function historyOptionLabel(key: string, label: string) {
  return displayedMetricLabel(key, historyGroups.find(group => group.keys[0] === key)?.title ?? label);
}

/** Find the closest chronological chart sample to an x coordinate in canvas CSS pixels. */
function nearestChartPoint(pointerX: number) {
  if (!chartPlot) return 0;
  const { points, x } = chartPlot;
  // Binary search finds the first sample at or after the pointer, then compares its nearer neighbor.
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (x(points[middle].time) < pointerX) low = middle + 1;
    else high = middle;
  }
  if (low > 0 && pointerX - x(points[low - 1].time) <= x(points[low].time) - pointerX)
    return low - 1;
  return low;
}

/**
 * Display series markers and a bounded tooltip for one plotted sample.
 * @param index - Index into the active plot samples.
 * @param announce - Also update the live region for keyboard navigation.
 */
function showChartPoint(index: number, announce = false) {
  if (!chartPlot) return;
  const { points, series, x, top, bottom, width } = chartPlot;
  const point = points[index];
  const dotX = x(point.time);
  const timestamp = chartClock.format(point.time * 1000);
  const values = [];
  const dots = [];
  const items = [];
  let anchorY = null;

  for (const line of series) {
    const value = point.metrics[line.key];
    if (!isFiniteNumber(value)) continue;
    const valueLabel = line.key === 'rainratein' && point.rainRateEstimated
      ? 'Rain rate (1-hour avg.)' : line.label;
    const measurement = valueLabel + ': ' + number.format(value) + line.unit;
    const item = document.createElement('li');
    item.textContent = measurement;
    item.style.setProperty('--series-color', line.color);
    items.push(item);
    values.push(measurement);

    const dot = document.createElement('span');
    const dotY = line.axis.y(value);
    anchorY ??= dotY;
    dot.style.top = (dotY - top) + 'px';
    dot.style.backgroundColor = line.color;
    dots.push(dot);
  }

  chartSelection = point.time;
  chartTime.dateTime = new Date(point.time * 1000).toISOString();
  chartTime.textContent = timestamp;
  tooltipValues.replaceChildren(...items);
  chartMarker.replaceChildren(...dots);
  chartMarker.hidden = false;
  chartMarker.style.left = dotX + 'px';
  chartMarker.style.top = top + 'px';
  chartMarker.style.height = (bottom - top) + 'px';
  chartTooltip.hidden = false;

  const tooltipWidth = chartTooltip.offsetWidth;
  const side = dotX + 12 + tooltipWidth <= width ? dotX + 12 : dotX - 12 - tooltipWidth;
  chartTooltip.style.left = Math.max(0, side) + 'px';
  chartTooltip.style.top = Math.max(top,
    Math.min((anchorY ?? top) - 18, bottom - chartTooltip.offsetHeight)) + 'px';
  if (announce) chartAnnouncement.textContent = timestamp + '. ' + values.join('; ');
}

/** Hide the marker and tooltip and clear the selected sample timestamp. */
function hideChartPoint() {
  chartMarker.hidden = true;
  chartTooltip.hidden = true;
  chartSelection = null;
}

/** Translate viewport pointer coordinates into chart space and select a nearby in-bounds sample. */
function updateChartPointer() {
  if (!chartPlot || !chartPointer) return;
  const bounds = canvas.getBoundingClientRect();
  const pointerX = chartPointer.clientX - bounds.left;
  const pointerY = chartPointer.clientY - bounds.top;
  const { left, right, top, bottom, points, x } = chartPlot;
  if (pointerX < left || pointerX > right || pointerY < top || pointerY > bottom) {
    hideChartPoint();
    return;
  }
  const index = nearestChartPoint(pointerX);
  if (Math.abs(x(points[index].time) - pointerX) > 24) hideChartPoint();
  else showChartPoint(index);
}

/** Discard pointer state and dismiss the chart selection. */
function clearChartPointer() {
  chartPointer = null;
  hideChartPoint();
}

const updateMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const readingHighlights = new Map<string, number>();
const highlightDuration = 650;

/** Find finite measurements whose formatted display value changed between current snapshots. */
function changedReadings(before: DashboardWeather | undefined, after: DashboardWeather) {
  const changed = new Set<string>();
  if (!before?.latest || !after?.latest) return changed;
  for (const [key] of metrics) {
    const value = currentWeatherMetric(key, after);
    const previous = currentWeatherMetric(key, before);
    if (isFiniteNumber(value) && isFiniteNumber(previous) && number.format(value) !== number.format(previous))
      changed.add(key);
  }
  return changed;
}

/** Animate changed numeric readings and remember their start times unless reduced motion is requested. */
function highlightNewReadings(changed: Set<string>) {
  if (updateMotion.matches) return;
  const now = performance.now();
  for (const [key, started] of readingHighlights)
    if (now - started >= highlightDuration) readingHighlights.delete(key);

  for (const key of changed) {
    readingHighlights.set(key, now);
    document.getElementById(key)?.animate(
      [{ color: '#9cdded', opacity: .65 }, { color: 'inherit', opacity: 1 }],
      { duration: highlightDuration, easing: 'ease-out' }
    );
  }
}

/** Resume a changed widget border pulse at its elapsed time after the card is rebuilt. */
function highlightWeatherTile(tile: HTMLElement, group: WeatherTile) {
  if (updateMotion.matches) return;
  const started = Math.max(...[group.key, ...group.detail].map(key => readingHighlights.get(key) ?? -Infinity));
  const elapsed = performance.now() - started;
  if (elapsed >= highlightDuration) return;
  const pulse = tile.animate(
    [{ borderColor: group.color, boxShadow: 'inset 0 0 0 2px ' + group.color }, { borderColor: '#405969', boxShadow: 'inset 0 0 0 2px transparent' }],
    { duration: highlightDuration, easing: 'ease-out' }
  );
  pulse.currentTime = elapsed;
}

/** Pulse advancing or corrected series endpoints when chart selection and range remain unchanged. */
function pulseChartReading(before: ChartPlot | null, after: ChartPlot) {
  if (updateMotion.matches || !before || !after || before.key !== after.key || before.hours !== after.hours)
    return;

  const stage = chartStage;
  for (const line of after.series) {
    const previous = before.series.find(candidate => candidate.key === line.key)?.points.at(-1);
    const point = line.points.at(-1);
    if (!previous || !point || point.time < previous.time ||
        (point.time === previous.time && point.value === previous.value))
      continue;

    const ring = document.createElement('span');
    ring.className = 'chart-update-ring';
    ring.setAttribute('aria-hidden', 'true');
    ring.style.left = after.x(point.time) + 'px';
    ring.style.top = line.axis.y(point.value) + 'px';
    ring.style.color = line.color;
    stage.append(ring);
    const pulse = ring.animate(
      [{ transform: 'translate(-50%, -50%) scale(.55)', opacity: 1 },
       { transform: 'translate(-50%, -50%) scale(1.8)', opacity: 0 }],
      { duration: highlightDuration, easing: 'ease-out' }
    );
    pulse.onfinish = () => ring.remove();
    pulse.oncancel = () => ring.remove();
  }
}


// Retain legend choices across refreshes and range changes without changing stored data.
const hiddenHistorySeries = new Set<string>();

/**
 * Render the selected history group with unit-based axes, gap-aware traces, legend controls, and selection.
 * @param animateNewReading - Pulse changed endpoints when this render follows a history refresh.
 */
function renderChart(animateNewReading = false) {
  const previousPlot = chartPlot;
  chartStage.querySelectorAll('.chart-update-ring').forEach(ring => ring.remove());
  const data = historyWeather;
  if (!data || historyMetric !== metric.value || data.hours !== Number(range.value)) return;
  const selected = metrics.find(([key]) => key === metric.value);
  if (!selected) return;
  const [selectedKey, defaultLabel] = selected;
  const group = historyGroups.find(({ keys }) => keys.includes(selectedKey));
  const label = displayedMetricLabel(selectedKey, group?.title ?? defaultLabel);
  const keys = group?.keys ?? [selectedKey];
  let series: ChartSeriesData[] = [];
  for (const [index, key] of keys.entries()) {
    const definition = metrics.find(([name]) => name === key);
    if (!definition) continue;
    const [, name, unit] = definition;
    const points = plottedMeasurements(data.history, key);
    if (!points.length) continue;
    let low = Infinity;
    let high = -Infinity;
    for (const point of points) {
      low = Math.min(low, point.value);
      high = Math.max(high, point.value);
    }
    series.push({ key, label: displayedMetricLabel(key, name), unit, points, low, high, color: chartColors[index] });
  }

  chartLegend.hidden = series.length === 0;
  chartLegend.replaceChildren(...series.map(line => {
    const item = document.createElement('li');
    item.style.setProperty('--series-color', line.color);
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.series = line.key;
    button.setAttribute('aria-pressed', String(!hiddenHistorySeries.has(line.key)));
    button.textContent = line.label + (line.unit ? ' (' + line.unit.trim() + ')' : '');
    button.addEventListener('click', () => {
      if (hiddenHistorySeries.has(line.key)) hiddenHistorySeries.delete(line.key);
      else hiddenHistorySeries.add(line.key);
      renderChart();
      chartLegend.querySelector<HTMLButtonElement>('[data-series="' + line.key + '"]')!.focus();
    });
    item.append(button);
    return item;
  }));
  const hasReadings = series.length > 0;
  series = series.filter(line => !hiddenHistorySeries.has(line.key));
  canvas.hidden = series.length === 0;
  if (series.length === 0) {
    chartPlot = null;
    hideChartPoint();
    summary.textContent = hasReadings ? 'All measurements hidden. Select a legend item to show it.' :
      'No readings for ' + label + ' in this time range.';
    return;
  }

  const points = data.history.filter(reading => series.some(line => isFiniteNumber(reading.metrics[line.key])));
  const resolution = data.bucketSeconds ? ' sampled timestamps · Up to one reading per ' +
    (data.bucketSeconds === 1800 ? '30 minutes' : data.bucketSeconds === 3600 ? 'hour' : '2 hours') : ' timestamps';
  summary.textContent = points.length.toLocaleString() + resolution;
  if (series.length === 1) {
    const [{ low, high, unit }] = series;
    summary.textContent += ' · Range ' + number.format(low) + unit + ' to ' + number.format(high) + unit;
  }
  canvas.setAttribute('aria-label', label + ' over time. ' + summary.textContent);

  const { width, height } = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  // Size the backing bitmap for display density while keeping drawing and hit testing in CSS pixels.
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(scale, scale);
  ctx.font = '13px system-ui';
  const top = 9;
  const bottom = height - 32;
  // Series with matching units share an axis, while mixed rain totals and rates receive separate scales.
  const units = [...new Set(series.map(line => line.unit))];
  const axes = units.map(unit => {
    const lines = series.filter(line => line.unit === unit);
    const low = Math.min(...lines.map(line => line.low));
    const high = Math.max(...lines.map(line => line.high));
    // Give constant-value series a visible scale and leave room around changing values.
    const padding = (high - low) * .08 || Math.max(Math.abs(low) * .01, .01);
    const min = group?.keys[0] === 'dailyrainin' || group?.keys[0] === 'windspeedmph'
      ? 0 : low - padding;
    const max = Math.max(min + .01, high + padding);
    const format = (value: number) => number.format(value) + (units.length > 1 ? unit : '');
    const ticks = Array.from({ length: 5 }, (_, index) => min + (max - min) * index / 4);
    const axis: ChartAxis = {
      ticks, format, color: units.length > 1 ? lines[0].color : '#bbcedb',
      width: Math.max(...ticks.map(tick => ctx.measureText(format(tick)).width)) + 14,
      y: value => bottom - (value - min) / (max - min) * (bottom - top)
    };
    return axis;
  });
  const plotSeries = series.map(line => ({ ...line, axis: axes[units.indexOf(line.unit)] }));
  const left = axes[0].width;
  const right = width - (axes[1]?.width ?? 10);
  const end = Math.max(data.until, points[points.length - 1].time);
  const start = data.until - data.hours * 3600;
  // Allow expected server sampling intervals while leaving genuine reporting outages disconnected.
  const maxGap = Math.max(data.staleAfterSeconds, (data.bucketSeconds ?? 0) * 2);
  const x = (time: number) => left + (time - start) / (end - start) * (right - left);
  chartPlot = { points, series: plotSeries, x, left, right, top, bottom, width, key: selectedKey, hours: data.hours };
  if (animateNewReading === true) pulseChartReading(previousPlot, chartPlot);
  if (chartPointer) updateChartPointer();
  else if (chartSelection !== null) showChartPoint(nearestChartPoint(x(chartSelection)));

  ctx.strokeStyle = '#425764';
  ctx.textBaseline = 'middle';
  for (const [index, axis] of axes.entries()) {
    ctx.fillStyle = axis.color;
    ctx.textAlign = index === 0 ? 'left' : 'right';
    const tickLabels = new Set();
    for (const value of axis.ticks) {
      const position = axis.y(value);
      const tickLabel = axis.format(value);
      if (!tickLabels.has(tickLabel)) {
        ctx.fillText(tickLabel, index === 0 ? 0 : width, position);
        tickLabels.add(tickLabel);
      }
      if (index !== 0) continue;
      ctx.beginPath();
      ctx.moveTo(left, position);
      ctx.lineTo(right, position);
      ctx.stroke();
    }
  }

  ctx.fillStyle = '#bbcedb';
  const dateFormat = data.hours <= 24 ? shortClock : day;
  const ticks = width < 500 ? 2 : 4;
  for (let tick = 0; tick <= ticks; tick++) {
    const time = start + (end - start) * tick / ticks;
    ctx.textAlign = tick === 0 ? 'left' : tick === ticks ? 'right' : 'center';
    ctx.fillText(dateFormat.format(time * 1000), x(time), bottom + 18);
  }

  for (const line of plotSeries) {
    const { points, axis, color } = line;
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let previous: ChartPoint | undefined;
    for (const point of points) {
      const position = x(point.time);
      const level = axis.y(point.value);
      if (previous && point.time - previous.time <= maxGap) ctx.lineTo(position, level);
      else ctx.moveTo(position, level);
      previous = point;
    }
    ctx.stroke();
    points.forEach((point, index) => {
      if (point.time - (points[index - 1]?.time ?? -Infinity) <= maxGap ||
          (points[index + 1]?.time ?? Infinity) - point.time <= maxGap) return;
      ctx.beginPath();
      ctx.arc(x(point.time), axis.y(point.value), 3, 0, 2 * Math.PI);
      ctx.fill();
    });
  }
}

for (const entry of metrics) registerMeasurement(entry);
metric.value = 'tempf';
setupSensorNames();
setupWeatherViews();

/**
 * Request only the specified metrics, using minutes for ranges shorter than one hour.
 * @param hours - Requested range in hours, including fractional hours.
 * @param keys - Protocol metric keys to include.
 * @param signal - Cancellation signal from the chart or widget request owner.
 * @returns Server history enriched with the requested range in hours.
 */
async function fetchWeatherHistory(hours: number, keys: string[], signal: AbortSignal): Promise<WeatherData> {
  const query = hours < 1 ? 'minutes=' + Math.round(hours * 60) : 'hours=' + hours;
  const url = '/api/weather/history?' + query + '&metrics=' + encodeURIComponent(keys.join(','));
  const response = await fetch(url, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Weather history request failed');
  const data: Omit<WeatherData, 'hours'> = await response.json();
  return { ...data, hours };
}

/**
 * Replace the chart request and accept only the latest metric and range selection.
 * @param animate - Pulse updated endpoints after a successful refresh.
 * @returns Whether the active request successfully updated the chart.
 */
async function refreshChart(animate = false): Promise<boolean> {
  const key = metric.value;
  const hours = Number(range.value);
  const keys = historyGroups.find(group => group.keys.includes(key))?.keys ?? [key];
  const matching = historyWeather?.hours === hours && historyMetric === key;
  pendingHistory?.abort();
  const request = new AbortController();
  pendingHistory = request;
  if (!matching) {
    historyWeather = undefined;
    chartPlot = null;
    hideChartPoint();
    canvas.hidden = true;
    chartLegend.hidden = true;
    summary.textContent = 'Loading chart readings…';
  }

  try {
    const data = await fetchWeatherHistory(hours, keys, request.signal);
    // A slower, superseded response must yield to the latest chart selection.
    if (pendingHistory !== request) return false;
    historyWeather = data;
    historyMetric = key;
    renderChart(animate);
  } catch (error) {
    if (!isAbortError(error) && !matching) summary.textContent = 'Could not load chart readings. Retrying…';
    return false;
  } finally {
    if (pendingHistory === request) pendingHistory = null;
  }
  return true;
}

/** Apply change highlights and rebuild both graphical cards and detailed readings. */
function renderCurrentReadings(changed: Set<string> = new Set()) {
  highlightNewReadings(changed);
  renderVisualConditions();
  renderQuickView();
}

/** Refresh archive summaries independently, merging them into current readings and scheduling retries. */
async function refreshSummary() {
  if (summaryPending) return;
  summaryPending = true;
  try {
    const response = await fetch('/api/weather/summary', { cache: 'no-store' });
    if (!response.ok) throw new Error('Weather summary request failed');
    const next: WeatherSummary = await response.json();
    overview = next;
    // Archive totals describe actual stored days, independently of the selected chart range.
    if (next.archiveStatistics) {
      const { days, entries } = next.archiveStatistics;
      requiredElement<HTMLElement>("#archive-statistics").textContent =
        "Days recorded: " + days.toLocaleString() + " · Database entries: " + entries.toLocaleString();
    }
    nextSummaryAt = Date.now() + 60_000;
    if (weather) {
      const updated = { ...weather, ...next };
      discoverWeatherMetrics(updated);
      const changed = changedReadings(weather, updated);
      weather = updated;
      updateSensorNameLabels();
      renderCurrentReadings(changed);
    }
  } catch (error) {
    nextSummaryAt = Date.now() + 15_000;
    console.warn('Could not refresh weather summaries.', error);
  } finally {
    summaryPending = false;
  }
}

/**
 * Poll current readings and coordinate independent forecast, summary, chart, and widget refreshes.
 * @param forceHistory - Refresh dependent data even for an unchanged sample and await chart and widget completion.
 * @returns Whether the current request and any awaited history requests completed successfully.
 */
async function refresh(forceHistory = false): Promise<boolean> {
  void refreshForecast(forceHistory);
  updateMoonPhase(Date.now() / 1000);
  pending?.abort();
  const request = new AbortController();
  pending = request;
  try {
    const response = await fetch('/api/weather/current', { signal: request.signal, cache: 'no-store' });
    if (!response.ok) throw new Error('Current weather request failed');
    const current: CurrentWeather = await response.json();
    if (pending !== request) return false;

    applyStationModel(current.stationModel ?? defaultStationModel);
    applyStationLocation(current.location ?? null);
    const data: DashboardWeather = { ...current, ...overview };
    // Compare sample content as well as its timestamp because repeated uploads can add or correct fields.
    const newSample = !weather || JSON.stringify(weather.latest) !== JSON.stringify(data.latest);
    const renamed = JSON.stringify(weather?.sensorNames) !== JSON.stringify(data.sensorNames);
    const changed = changedReadings(weather, data);
    weather = data;
    if (newSample || renamed) {
      discoverWeatherMetrics(data);
      if (!savingName) applySensorNames(data.sensorNames);
      renderCurrentReadings(changed);
      if (renamed && !newSample) renderChart();
    }

    updateConditionLogo(current);
    const latest = data.latest;
    // Either an old observation or an old receipt makes the displayed reading stale.
    const stale = latest && (data.until - latest.received > data.staleAfterSeconds ||
      data.until - latest.time > data.staleAfterSeconds);
    stationStatus.dataset.state = latest ? (stale ? 'stale' : 'connected') : 'waiting';
    stationStatus.textContent = latest
      ? (stale ? 'Stale reading · ' : 'Last reading · ') + clock.format(latest.time * 1000)
      : 'Waiting for the first station upload';

    // Summaries can scan a year of data after startup. Keep them off the current-reading path.
    if (forceHistory || Date.now() >= nextSummaryAt) void refreshSummary();
    const chartRequest = forceHistory || newSample || (!historyWeather && !pendingHistory)
      ? refreshChart(true) : Promise.resolve(true);
    const widgetRequest = activeView === 'graphical' &&
      (forceHistory || newSample || (!widgetWeather && !pendingWidgets))
      ? refreshWidgetHistory() : Promise.resolve(true);

    if (forceHistory) {
      const [chartReady, widgetsReady] = await Promise.all([chartRequest, widgetRequest]);
      return pending === request && chartReady && widgetsReady;
    }
  } catch (error) {
    if (!isAbortError(error)) {
      stationStatus.textContent = 'Could not refresh station data. Retrying…';
      stationStatus.dataset.state = 'error';
    }
    return false;
  } finally {
    if (pending === request) pending = null;
  }
  return true;
}


/** Record mouse, pen, or touch viewport coordinates and update the chart selection. */
function chartPointerEvent(event: PointerEvent) {
  chartPointer = { clientX: event.clientX, clientY: event.clientY };
  updateChartPointer();
}

canvas.addEventListener('pointermove', event => {
  if (event.pointerType !== 'touch') chartPointerEvent(event);
});
canvas.addEventListener('pointerdown', chartPointerEvent);
canvas.addEventListener('pointerleave', event => {
  if (event.pointerType !== 'touch') clearChartPointer();
});
canvas.addEventListener('blur', clearChartPointer);
canvas.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    clearChartPointer();
    return;
  }
  if (!chartPlot || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  chartPointer = null;
  const { points, x } = chartPlot;
  const last = points.length - 1;
  let index = chartSelection === null ? null : nearestChartPoint(x(chartSelection));
  if (event.key === 'Home') index = 0;
  else if (event.key === 'End') index = last;
  else if (index === null) index = event.key === 'ArrowLeft' ? last : 0;
  else index = Math.max(0, Math.min(last, index + (event.key === 'ArrowLeft' ? -1 : 1)));
  showChartPoint(index, true);
});


metric.addEventListener('change', () => {
  clearChartPointer();
  void refreshChart();
});
const dashboard = requiredElement<HTMLElement>('main');
let refreshFeedbackTimer: number | undefined;

/** Restart the dashboard feedback animation after a successful manual refresh. */
function showManualRefreshFeedback() {
  clearTimeout(refreshFeedbackTimer);
  dashboard.classList.remove('refresh-feedback');
  // Commit the removal so a second quick refresh restarts the CSS animation.
  dashboard.getBoundingClientRect();
  dashboard.classList.add('refresh-feedback');
  refreshFeedbackTimer = setTimeout(() => dashboard.classList.remove('refresh-feedback'), 1100);
}

const refreshButton = requiredElement<HTMLButtonElement>('#refresh-weather');
refreshButton.addEventListener('click', async () => {
  if (refreshButton.getAttribute('aria-busy') === 'true') return;
  refreshButton.setAttribute('aria-busy', 'true');
  try {
    if (await refresh(true)) showManualRefreshFeedback();
  } finally {
    refreshButton.removeAttribute('aria-busy');
  }
});
range.addEventListener('change', () => { void refreshChart(); });
const autoRefreshButton = requiredElement<HTMLButtonElement>('#toggle-auto-refresh');
const autoRefreshLabel = requiredElement<HTMLElement>('[data-auto-refresh-label]', autoRefreshButton);
const autoRefreshIcon = requiredElement<HTMLElement>('[data-auto-refresh-icon]', autoRefreshButton);
const autoRefreshStatus = requiredElement<HTMLElement>('#auto-refresh-status');
let autoRefreshPaused = false;

// Pausing controls scheduled polls. Resuming explicitly requests fresh current, summary, and chart data.
autoRefreshButton.addEventListener('click', () => {
  autoRefreshPaused = !autoRefreshPaused;
  autoRefreshLabel.textContent = autoRefreshPaused ? 'Resume' : 'Pause';
  autoRefreshIcon.style.setProperty('--refresh-icon', 'url("vendor/bootstrap-icons/' + (autoRefreshPaused ? 'play-fill' : 'pause-fill') + '.svg")');
  const action = autoRefreshPaused ? 'Resume automatic refresh' : 'Pause automatic refresh';
  autoRefreshButton.setAttribute('aria-label', action);
  autoRefreshButton.title = action;
  autoRefreshButton.setAttribute('aria-pressed', String(autoRefreshPaused));
  autoRefreshStatus.textContent = autoRefreshPaused ? 'Automatic refresh paused.' : 'Automatic refresh resumed.';
  if (!autoRefreshPaused) {
    void refresh(true);
  }
});

updateHeaderClock();
setInterval(updateHeaderClock, 1000);
window.addEventListener('resize', () => renderChart());
refresh();
setInterval(() => { if (!autoRefreshPaused && !pending) refresh(); }, 15000);
