/** @file Stored-reading tables, station-date selection, and cancellable daily detail loading. */

/** Per-reading metric average and extrema with occurrence times in Unix seconds. */
interface GridStatistics {
  average: number;
  high: number;
  highTime: number;
  low: number;
  lowTime: number;
}
/** Reading count and per-metric statistics for a day or selected date range. */
interface GridStatisticsSet {
  count: number;
  metrics: Record<string, GridStatistics>;
}
/** Statistics for one station-local calendar date in YYYY-MM-DD form. */
interface GridDay {
  date: string;
  statistics: GridStatisticsSet;
}
/** Server-computed range summary and daily statistics from stored readings. */
interface GridReport {
  summary: GridStatisticsSet;
  days: GridDay[];
}

const historyData = requiredElement<HTMLDetailsElement>('#history-data');
const dataStartButton = requiredElement<HTMLButtonElement>('#data-start');
const dataEndButton = requiredElement<HTMLButtonElement>('#data-end');
const dataRetry = requiredElement<HTMLButtonElement>('#data-retry');
const dataCalendar = requiredElement<HTMLElement>('#data-calendar');

const dataCalendarDays = requiredElement<HTMLElement>('#data-calendar-days');
const dataStatus = requiredElement<HTMLElement>('#data-status');
const dataTables = requiredElement<HTMLElement>('#data-tables');
let dataDates: string[] = [];
let dataTimeZone = 'UTC';
let dataStart = '';
let dataEnd = '';
let dataDateTarget: 'start' | 'end' = 'start';
let dataRequest: AbortController | undefined;

/** Format a calendar date without allowing the browser time zone to shift its day. */
function dataDateLabel(date: string): string {
  return new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' })
    .format(new Date(date + 'T12:00:00Z'));
}

/** Format a Unix timestamp in seconds using the station time zone from the date catalog. */
function dataTimeLabel(time: number): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: dataTimeZone, year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', second: '2-digit'
  }).format(time * 1000);
}

/** Hide the date picker and clear the expanded state of both date controls. */
function closeDataCalendar() {
  dataCalendar.hidden = true;
  dataStartButton.setAttribute('aria-expanded', 'false');
  dataEndButton.setAttribute('aria-expanded', 'false');
}

let dataDatePicker: BootstrapDatepicker | undefined;

/** Accept only a date returned by SQLite, including when selection is changed programmatically. */
function selectDataDate(date: string | undefined) {
  if (!date || !dataDates.includes(date)) {
    return;
  }
  if (dataDateTarget === 'start') {
    dataStart = date;
    if (dataEnd < date) {
      dataEnd = date;
    }
  } else {
    dataEnd = date;
    if (dataStart > date) {
      dataStart = date;
    }
  }
  closeDataCalendar();
  void loadDataTable(false);
}
dataCalendarDays.addEventListener('change.bs.datepicker', () => {
  selectDataDate(dataDatePicker!.getSelectedDates()[0]);
});

/** Open a picker for one range endpoint using only dates present in the current database catalog. */
function openDataCalendar(target: 'start' | 'end') {
  dataDateTarget = target;
  const date = target === 'start' ? dataStart : dataEnd;
  // Recreate from the current database catalog so newly received days become selectable.
  dataDatePicker?.dispose();
  // The vendor disposes its root element. Keep our accessible wrapper and replace only its child.
  const calendar = element('div', 'station-datepicker');
  calendar.tabIndex = 0;
  dataCalendarDays.replaceChildren(calendar);
  dataDatePicker = new bootstrap.Datepicker(calendar, {
    inline: true,
    displayMonthsCount: 2,
    firstWeekday: 0,
    dateMin: dataDates[0],
    dateMax: dataDates[dataDates.length - 1],
    selectedDates: [date],
    // Bootstrap's native picker uses Vanilla Calendar Pro internally. An allow-list
    // handles missing days inside the range as well as the minimum and maximum.
    vcpOptions: { disableAllDates: true, enableDates: dataDates }
  });
  dataCalendar.hidden = false;
  dataStartButton.setAttribute('aria-expanded', String(target === 'start'));
  dataEndButton.setAttribute('aria-expanded', String(target === 'end'));
  calendar.focus();
}
/** Order report metrics with core station measurements first, followed by categorized extra channels. */
function gridColumns(report: GridReport): string[] {
  const preferred = [
    'tempf', 'feelslike', 'dewptf', 'windchillf', 'windspeedmph', 'windgustmph', 'maxdailygust', 'winddir',
    'rainratein', 'dailyrainin', 'hourlyrainin', 'eventrainin', 'weeklyrainin', 'monthlyrainin', 'yearlyrainin',
    'totalrainin', 'baromrelin', 'baromabsin', 'humidity', 'uv', 'solarradiation',
    'tempinf', 'feelslikein', 'dewptinf', 'humidityin', 'temp1f', 'heatindex1f', 'dewpt1f', 'humidity1'
  ];
  // Lead with the main station readings and place additional channels after the standard measurements.
  const positions = new Map(preferred.map((key, index) => [key, index]));
  return Object.keys(report.summary.metrics).sort((left, right) => {
    return (positions.get(left) ?? preferred.length) - (positions.get(right) ?? preferred.length)
      || measurementCategory(left).localeCompare(measurementCategory(right))
      || gridColumnLabel(left).localeCompare(gridColumnLabel(right));
  });
}
/** Resolve a report metric to its custom sensor label, falling back to the protocol key. */
function gridColumnLabel(key: string): string {
  const label = metrics.find(([name]) => name === key)?.[1] ?? additionalMetrics[key]?.[0] ?? key;
  return displayedMetricLabel(key, label);
}

/** Create a table header for the supplied metrics and row-heading label. */
function gridTable(keys: string[], firstColumn: string): HTMLTableElement {
  const table = element('table', 'history-data-table table table-sm table-striped table-hover align-middle mb-0');
  const head = element('thead');
  const row = element('tr');
  for (const label of [firstColumn, ...keys.map(gridColumnLabel)]) {
    const cell = element('th', '', label);
    cell.scope = 'col';
    row.append(cell);
  }
  head.append(row);
  table.append(head);
  return table;
}

/** Wrap a wide table in a named region that keyboard users can focus and scroll. */
function tableScroll(table: HTMLTableElement, label: string): HTMLElement {
  const scroll = element('div', 'data-table-scroll table-responsive');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', label);
  scroll.append(table);
  return scroll;
}

/** Use all readings in each statistic, with times on both high and low values. */
function statisticsTable(statistics: GridStatisticsSet, keys: string[], label: string): HTMLElement {
  const table = gridTable(keys, 'Statistic');
  const body = element('tbody');
  for (const kind of ['average', 'high', 'low'] as const) {
    const row = element('tr');
    const heading = element('th', '', { average: 'Average', high: 'High', low: 'Low' }[kind]);
    heading.scope = 'row';
    row.append(heading);
    for (const key of keys) {
      const cell = element('td');
      const stat = statistics.metrics[key];
      if (stat) {
        cell.append(element('span', '', readingText(key, stat[kind])));
        if (kind !== 'average') {
          const time = kind === 'high' ? stat.highTime : stat.lowTime;
          cell.append(element('small', '', dataTimeLabel(time)));
        }
      } else {
        cell.textContent = '—';
      }
      row.append(cell);
    }
    body.append(row);
  }
  table.append(body);
  return tableScroll(table, label);
}

/**
 * Fetch all readings for one day and display them in pages of 100 rows.
 * @param date - Station-local date in YYYY-MM-DD form.
 * @param keys - Ordered metric columns shared with the report.
 * @param target - Container for loading, paging, and error feedback.
 * @param signal - Cancellation signal owned by the enclosing date-range request.
 */
async function loadGridDay(date: string, keys: string[], target: HTMLElement, signal: AbortSignal) {
  target.textContent = 'Loading readings…';
  try {
    const response = await fetch('/api/weather/table/day?date=' + date, { signal, cache: 'no-store' });
    if (!response.ok) {
      throw new Error('Daily readings failed');
    }
    const readings: WeatherReading[] = await response.json();
    if (signal.aborted) {
      return;
    }
    let offset = 0;
    // Fetch a complete day once and bound the number of table rows attached to the DOM.
    const pageSize = 100;
    const previous = element('button', 'btn-outline theme-primary btn-sm', 'Previous');
    const next = element('button', 'btn-outline theme-primary btn-sm', 'Next');
    previous.type = next.type = 'button';
    const pageStatus = element('span');
    pageStatus.setAttribute('role', 'status');
    const controls = element('div', 'data-pagination');
    controls.append(previous, pageStatus, next);
    const rows = element('div');
    /** Replace only the current page of rows and update paging bounds and status. */
    function renderPage() {
      const table = gridTable(keys, 'Time');
      const body = element('tbody');
      for (const reading of readings.slice(offset, offset + pageSize)) {
        const row = element('tr');
        const time = element('th', '', dataTimeLabel(reading.time));
        time.scope = 'row';
        row.append(time);
        for (const key of keys) {
          const cell = element('td', '', readingText(key, reading.metrics[key]));
          if (key === 'rainratein' && reading.rainRateEstimated) {
            cell.title = 'Estimated from the preceding hour’s rainfall';
          }
          row.append(cell);
        }
        body.append(row);
      }
      table.append(body);
      rows.replaceChildren(tableScroll(table, 'Readings for ' + dataDateLabel(date)));
      previous.disabled = offset === 0;
      next.disabled = offset + pageSize >= readings.length;
      pageStatus.textContent = readings.length === 0 ? 'No readings' :
        (offset + 1) + '–' + Math.min(offset + pageSize, readings.length) + ' of ' + readings.length;
    }
    previous.addEventListener('click', () => { offset -= pageSize; renderPage(); });
    next.addEventListener('click', () => { offset += pageSize; renderPage(); });
    renderPage();
    target.replaceChildren(controls, rows);
  } catch (error) {
    if (!isAbortError(error)) {
      target.textContent = 'Could not load readings. Close and reopen this day to retry.';
    }
  }
}

/** Render range and daily summaries with individual readings loaded when a day is expanded. */
function renderGridReport(report: GridReport, signal: AbortSignal) {
  const keys = gridColumns(report);
  const fragment = document.createDocumentFragment();
  fragment.append(element('h3', '', 'Summary · ' + dataDateLabel(dataStart) + ' – ' + dataDateLabel(dataEnd)),
    element('p', 'data-context', report.summary.count + ' readings · Per-reading averages · ' + dataTimeZone),
    statisticsTable(report.summary, keys, 'Selected date summary'),
    element('h3', '', 'Daily details'));
  for (const day of [...report.days].reverse()) {
    const section = element('section', 'data-day');
    section.append(element('h4', '', dataDateLabel(day.date)),
      statisticsTable(day.statistics, keys, 'Statistics for ' + dataDateLabel(day.date)));
    const details = element('details', 'data-day-readings');
    details.append(element('summary', '', 'Individual readings · ' + day.statistics.count));
    const rows = element('div');
    let loading = false;
    details.addEventListener('toggle', async () => {
      if (!details.open || loading) {
        return;
      }
      loading = true;
      await loadGridDay(day.date, keys, rows, signal);
      loading = false;
    });
    details.append(rows);
    section.append(details);
    fragment.append(section);
  }
  dataTables.replaceChildren(fragment);
}

/**
 * Replace the active report request and cancel its dependent daily requests.
 * @param refreshDates - Reload the stored-date catalog and station time zone before fetching the report.
 */
async function loadDataTable(refreshDates: boolean) {
  // Cancel the previous date selection before accepting a catalog, summary, or daily response.
  dataRequest?.abort();
  const request = new AbortController();
  dataRequest = request;
  dataStatus.textContent = 'Loading data…';
  dataRetry.hidden = true;
  dataTables.replaceChildren();
  closeDataCalendar();
  try {
    if (refreshDates) {
      const response = await fetch('/api/weather/dates', { signal: request.signal, cache: 'no-store' });
      if (!response.ok) {
        throw new Error('Date catalog failed');
      }
      const catalog: { dates: string[]; timeZone: string } = await response.json();
      if (request.signal.aborted) {
        return;
      }
      dataDates = catalog.dates;
      dataTimeZone = catalog.timeZone;
      dataStartButton.disabled = dataEndButton.disabled = dataDates.length === 0;
      if (dataDates.length === 0) {
        dataStatus.textContent = 'No stored readings available.';
        return;
      }
      // Start with the latest stored day, then retain the user’s selected dates across reopening.
      if (!dataDates.includes(dataStart)) {
        dataStart = dataDates[dataDates.length - 1];
      }
      if (!dataDates.includes(dataEnd)) {
        dataEnd = dataStart;
      }
    }
    dataStartButton.textContent = 'From ' + dataDateLabel(dataStart);
    dataEndButton.textContent = 'To ' + dataDateLabel(dataEnd);
    const response = await fetch('/api/weather/table?start=' + dataStart + '&end=' + dataEnd,
      { signal: request.signal, cache: 'no-store' });
    if (!response.ok) {
      throw new Error('History table failed');
    }
    const report: GridReport = await response.json();
    if (request.signal.aborted) {
      return;
    }
    renderGridReport(report, request.signal);
    dataStatus.textContent = '';
  } catch (error) {
    if (!isAbortError(error)) {
      dataStatus.textContent = 'Could not load the data table. Try again.';
      dataRetry.hidden = false;
    }
  }
}

historyData.addEventListener('toggle', () => {
  if (historyData.open) {
    void loadDataTable(true);
  } else {
    // Cancel the previous date selection before accepting a catalog, summary, or daily response.
    dataRequest?.abort();
    closeDataCalendar();
  }
});
dataStartButton.addEventListener('click', () => openDataCalendar('start'));
dataEndButton.addEventListener('click', () => openDataCalendar('end'));

dataCalendar.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    closeDataCalendar();
    (dataDateTarget === 'start' ? dataStartButton : dataEndButton).focus();
  }
});
dataRetry.addEventListener('click', () => { void loadDataTable(true); });

const showHistoryData = requiredElement<HTMLInputElement>('#show-history-data');
try {
  // Explicit opt-in keeps the full data-table section hidden for new or invalid preferences.
  showHistoryData.checked = localStorage.getItem('stationview-show-data-table') === 'true';
} catch {
  // Blocked storage still allows the checkbox to control the current page.
}

/** Hide the entire section and cancel work when it is switched off. Showing leaves it collapsed. */
function applyDataTableVisibility(visible: boolean) {
  historyData.hidden = !visible;
  if (!visible) {
    historyData.open = false;
    dataRequest?.abort();
    closeDataCalendar();
  }
}
applyDataTableVisibility(showHistoryData.checked);
showHistoryData.addEventListener('change', () => {
  applyDataTableVisibility(showHistoryData.checked);
  try {
    localStorage.setItem('stationview-show-data-table', String(showHistoryData.checked));
  } catch {
    // Preserve the user's current choice even if this browser cannot remember it.
  }
});
