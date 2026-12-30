/** @file Daily and hourly forecast presentations backed by separate server-cache requests. */

/** Provider forecast interval with offset-bearing local timestamps and nullable rain probability. */
interface ForecastPeriod {
  name: string; startTime: string; endTime: string; isDaytime: boolean;
  temperature: number; temperatureUnit: string; windSpeed: string; windDirection: string;
  shortForecast: string; detailedForecast: string; probabilityOfPrecipitation: { value: number | null };
}
/** Server-cached forecast response, including availability status and provider periods. */
interface ForecastSnapshot {
  status: string; fetchedAt: string | null; updatedAt: string | null; periods: ForecastPeriod[];
}
const forecastPanel = requiredElement<HTMLElement>('#forecast');
const forecastDays = requiredElement<HTMLElement>('#forecast-days');
const forecastTableWrap = requiredElement<HTMLElement>('#forecast-table-wrap');
const forecastTableHead = requiredElement<HTMLElement>('#forecast-table-head');
const forecastTableBody = requiredElement<HTMLElement>('#forecast-table-body');
const forecastStatus = requiredElement<HTMLElement>('#forecast-status');
const forecastDetail = requiredElement<HTMLElement>('#forecast-detail');
const showForecast = requiredElement<HTMLInputElement>('#show-forecast');
/** Independently cached daily and hourly forecast presentations. */
type ForecastView = 'daily' | 'hourly';
let forecastMode: ForecastView = 'daily';
const forecastFeeds: Record<ForecastView, { data?: ForecastSnapshot; pending: boolean; nextAt: number }> = {
  daily: { pending: false, nextAt: 0 }, hourly: { pending: false, nextAt: 0 }
};
const forecastNavigation = requiredElement<HTMLElement>('#forecast-navigation');
const forecastHoursLabel = requiredElement<HTMLElement>('#forecast-hours-label');
const forecastEarlier = requiredElement<HTMLButtonElement>('#forecast-earlier');
const forecastLater = requiredElement<HTMLButtonElement>('#forecast-later');
let forecastHourOffset = 0;
let selectedForecastDate = '';
try {
  showForecast.checked = localStorage.getItem('stationview-show-forecast') !== 'false';
  forecastMode = localStorage.getItem('stationview-forecast-view') === 'hourly' ? 'hourly' : 'daily';
} catch {
  // A restricted browser still shows the forecast and permits temporary visibility changes.
}
forecastPanel.hidden = !showForecast.checked;
showForecast.addEventListener('change', () => {
  forecastPanel.hidden = !showForecast.checked;
  try {
    localStorage.setItem('stationview-show-forecast', String(showForecast.checked));
  } catch {
    // Keep the current checkbox choice when browser storage is unavailable.
  }
  if (showForecast.checked) void refreshForecast(true);
});

/** Switch locally between separately cached feeds; a slow response cannot overwrite the selected view. */
function applyForecastView() {
  forecastNavigation.hidden = forecastMode !== 'hourly';
  for (const button of document.querySelectorAll<HTMLElement>('[data-forecast-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.forecastView === forecastMode));
  }
  const data = forecastFeeds[forecastMode].data;
  if (data) renderForecast(data);
  else {
    forecastDays.replaceChildren();
    forecastTableBody.replaceChildren();
    forecastTableWrap.hidden = true;
    forecastDetail.textContent = '';
    forecastHoursLabel.textContent = '';
    forecastEarlier.disabled = true;
    forecastLater.disabled = true;
    forecastStatus.textContent = 'Loading forecast…';
  }
}
for (const button of document.querySelectorAll<HTMLElement>('[data-forecast-view]')) {
  button.addEventListener('click', () => {
    forecastMode = button.dataset.forecastView as ForecastView;
    forecastHourOffset = 0;
    selectedForecastDate = '';
    applyForecastView();
    try { localStorage.setItem('stationview-forecast-view', forecastMode); } catch { /* Session-only preference. */ }
    void refreshForecast();
  });
}
/** Move the hourly forecast by seven entries and reset selection before rendering the cached feed. */
function pageForecastHours(direction: number) {
  forecastHourOffset = Math.max(0, forecastHourOffset + direction * 7);
  selectedForecastDate = '';
  renderForecast(forecastFeeds.hourly.data!);
}
forecastEarlier.addEventListener('click', () => pageForecastHours(-1));
forecastLater.addEventListener('click', () => pageForecastHours(1));
applyForecastView();

/** Format the provider's wall-clock text without converting it to the browser's location. */
function forecastHourLabel(period: ForecastPeriod): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
    .format(new Date(period.startTime.slice(0, 19) + 'Z'));
}

/** Render cached periods grouped by the provider's local date, preserving tonight-only periods. */
function renderForecast(data: ForecastSnapshot) {
  forecastDays.replaceChildren();
  forecastTableHead.replaceChildren();
  forecastTableBody.replaceChildren();
  forecastDetail.textContent = '';
  const messages: Record<string, string> = {
    'location-required': 'Set the station location in Configuration to see its forecast.',
    unavailable: 'Forecast unavailable. Retrying automatically.'
  };
  forecastStatus.textContent = messages[data.status] ??
    (data.status === 'stale' ? 'Cached forecast · ' : '') + 'Last updated ' + new Date(data.fetchedAt!).toLocaleString();
  const hourly = forecastMode === 'hourly';
  const byDate = new Map<string, ForecastPeriod[]>();
  for (const period of data.periods.filter(period => Date.parse(period.endTime) > Date.now())) {
    const date = hourly ? period.startTime : period.startTime.slice(0, 10);
    const periods = byDate.get(date) ?? [];
    periods.push(period);
    byDate.set(date, periods);
  }
  const entries = [...byDate];
  forecastHourOffset = Math.min(forecastHourOffset, Math.max(0, Math.floor((entries.length - 1) / 7) * 7));
  const offset = hourly ? forecastHourOffset : 0;
  const visible = entries.slice(offset, offset + 7);
  forecastTableWrap.hidden = visible.length === 0;
  const tableHeading = element('tr');
  for (const label of hourly ? ['Hour', 'Conditions', 'Temperature', 'Rain chance', 'Wind'] : ['Day', 'Conditions', 'High', 'Low', 'Rain chance', 'Wind']) {
    const cell = element('th', '', label);
    cell.setAttribute('scope', 'col');
    tableHeading.append(cell);
  }
  forecastTableHead.append(tableHeading);
  forecastEarlier.disabled = offset === 0;
  forecastLater.disabled = offset + 7 >= entries.length;
  // Display the provider's local clock, independently of the viewing browser's time zone.
  const hourLabel = (period: ForecastPeriod) => period.startTime.slice(0, 10) + ' · ' + forecastHourLabel(period);
  forecastHoursLabel.textContent = hourly && visible.length ? hourLabel(visible[0][1][0]) + ' – ' + hourLabel(visible[visible.length - 1][1][0]) + ' (station time)' : '';
  for (const [date, periods] of visible) {
    const primary = periods.find(period => period.isDaytime) ?? periods[0];
    const night = periods.find(period => !period.isDaytime);
    // Read the provider's calendar date directly so a browser time zone cannot shift the day.
    const dateLabel = Number(primary.startTime.slice(5, 7)) + '/' + Number(primary.startTime.slice(8, 10));
    const button = element('button', 'forecast-day');
    button.type = 'button';
    const icon = element('img', 'forecast-icon');
    const icons: [RegExp, string][] = [[/thunder/i, 'lightning'], [/rain|shower/i, 'rain'], [/partly|mostly sunny/i, 'mixed'], [/cloud|fog/i, 'cloud']];
    const condition = icons.find(([pattern]) => pattern.test(primary.shortForecast))?.[1] ?? (primary.isDaytime ? 'sun' : 'night');
    icon.src = 'conditions/' + condition + '.svg';
    icon.alt = '';
    button.append(element('span', 'forecast-day-name', hourly ? forecastHourLabel(primary) : primary.name + ' ' + dateLabel),
      icon,
      element('span', 'forecast-condition', primary.shortForecast),
      element('span', 'forecast-temperature', `${primary.temperature}°${primary.temperatureUnit}`));
    if (!hourly && primary.isDaytime && night) button.append(element('span', 'forecast-low', `Low ${night.temperature}°${night.temperatureUnit}`));
    if (hourly) button.append(element('span', 'forecast-wind', `${primary.windDirection} ${primary.windSpeed}`));
    const rain = primary.probabilityOfPrecipitation.value;
    button.append(element('span', 'forecast-rain', rain === null ? 'Rain chance unavailable' : `${rain}% chance of rain`));
    // Both responsive presentations share the same data, selection, and detail announcement.
    const row = element('tr');
    const rowButton = element('button', 'forecast-row-button', hourly ? forecastHourLabel(primary) : primary.name);
    rowButton.type = 'button';
    rowButton.append(element('span', 'forecast-row-date', dateLabel));
    const periodCell = element('th');
    periodCell.setAttribute('scope', 'row');
    periodCell.append(rowButton);
    row.append(periodCell);
    const conditionsCell = element('td');
    const conditions = element('div', 'forecast-row-condition');
    conditions.append(icon.cloneNode(true), element('span', '', primary.shortForecast));
    conditionsCell.append(conditions);
    row.append(conditionsCell);
    if (hourly) {
      row.append(element('td', 'forecast-cell-number', `${primary.temperature}°${primary.temperatureUnit}`));
    } else {
      row.append(element('td', 'forecast-cell-number', primary.isDaytime ? `${primary.temperature}°${primary.temperatureUnit}` : '—'),
        element('td', 'forecast-cell-number forecast-cell-low', night ? `${night.temperature}°${night.temperatureUnit}` : '—'));
    }
    row.append(element('td', 'forecast-cell-number', rain === null ? '—' : `${rain}%`),
      element('td', 'forecast-cell-number', `${primary.windDirection} ${primary.windSpeed}`.trim()));
    rowButton.setAttribute('aria-pressed', 'false');
    for (const [index, cell] of [...row.children].entries()) {
      (cell as HTMLElement).dataset.label = tableHeading.children[index].textContent!;
    }
    forecastTableBody.append(row);
    const select = () => {
      selectedForecastDate = date;
      for (const day of forecastDays.querySelectorAll('button')) day.setAttribute('aria-pressed', String(day === button));
      for (const entry of forecastTableBody.querySelectorAll('tr')) {
        const selected = entry === row;
        entry.dataset.selected = String(selected);
        entry.querySelector('button')!.setAttribute('aria-pressed', String(selected));
      }
      forecastDetail.textContent = periods.map(period => `${hourly ? hourLabel(period) : period.name}: ${period.detailedForecast || period.shortForecast}`).join(' ');
    };
    button.addEventListener('click', select);
    rowButton.addEventListener('click', select);
    button.setAttribute('aria-pressed', 'false');
    forecastDays.append(button);
    if (selectedForecastDate === date) select();
  }
  if (!forecastDays.querySelector('[aria-pressed="true"]')) forecastDays.querySelector('button')?.click();
}

/** Read the server's persistent cache; dashboard refreshes never directly contact the forecast provider. */
async function refreshForecast(force = false) {
  // Capture the selected feed before awaiting so a view switch cannot redirect the response.
  const mode = forecastMode;
  const feed = forecastFeeds[mode];
  if (!showForecast.checked || feed.pending || (!force && Date.now() < feed.nextAt)) return;
  feed.pending = true;
  feed.nextAt = Date.now() + 60_000;
  try {
    const response = await fetch(mode === 'hourly' ? '/api/forecast/hourly' : '/api/forecast', { cache: 'no-store' });
    if (!response.ok) throw new Error('Forecast cache unavailable');
    feed.data = await response.json();
    if (mode === forecastMode) renderForecast(feed.data!);
  } catch {
    // Preserve the visible last response even when this browser loses access to StationView itself.
    if (mode !== forecastMode) return;
    if (feed.data) renderForecast(feed.data);
    forecastStatus.textContent = feed.data ? 'Offline · showing the last received forecast.' : 'Forecast unavailable. Retrying automatically.';
  } finally {
    feed.pending = false;
  }
}
