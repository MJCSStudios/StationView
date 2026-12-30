/** @file Detailed current readings and station-calendar extrema for the full reading list. */

const quickView = requiredElement<HTMLElement>('#quick-view-readings');

/** Rebuild the detailed reading list, omitting unavailable values and discovering numbered channels. */
function renderQuickView() {
  const data = weather;
  const latest = data?.latest;
  if (!data || !latest) {
    quickView.textContent = 'Waiting for the first station upload.';
    return;
  }

  const values = latest.metrics;
  const temperatureRanges = data.temperatureRanges ?? {};
  const sections = document.createDocumentFragment();
  /** Format one current or archive-derived measurement; null lets the section omit missing readings. */
  function measurement(key: string, label: string, unit: string): [string, string | null] {
    const value = currentWeatherMetric(key);
    return [label, isFiniteNumber(value) ? number.format(value) + unit : null];
  }

  /** Append a nonempty sensor section with accessible dates for calendar high/low values. */
  function section(title: string, rows: [string, string | null][], sensorKey?: string) {
    const list = element('dl', 'quick-view-list');
    for (const [label, value] of rows) {
      if (value === null) continue;
      const row = element('div');
      row.append(element('dt', '', label), element('dd', '', value));
      const period = label.startsWith('Weekly') ? 'week' : label.startsWith('Monthly') ? 'month' : label.startsWith('Yearly') ? 'year' : undefined;
      const span = period && sensorKey ? temperatureRanges[sensorKey]?.[period] : undefined;
      if (span?.highDate && span.lowDate) {
        // Calendar dates carry no time zone offset, so local noon preserves their day when formatting.
        const formatDate = (date: string) => new Date(date + 'T12:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
        row.title = 'High on ' + formatDate(span.highDate) + '; low on ' + formatDate(span.lowDate);
        row.setAttribute('aria-label', label + ': ' + value + '. ' + row.title);
      }
      list.append(row);
    }
    if (!list.childElementCount) return;
    const group = element('section', 'quick-view-group');
    group.append(element('h3', '', title), list);
    sections.append(group);
  }

  /** Format available high/low summaries for each supported station-calendar period. */
  function temperatureRows(key: string): [string, string | null][] {
    const ranges = temperatureRanges[key];
    const periods: [TemperaturePeriod, string][] = [
      ['today', 'Today’s high / low'], ['yesterday', 'Yesterday’s high / low'],
      ['week', 'Weekly high / low'], ['month', 'Monthly high / low'], ['year', 'Yearly high / low']
    ];
    return periods.map(([period, label]) => {
      const span = ranges?.[period];
      return [label, span ? number.format(span.high) + '°F / ' + number.format(span.low) + '°F' : null];
    });
  }

  section(sensorNames.outdoor ?? 'Outdoor', [
    measurement('tempf', 'Temperature', '°F'), measurement('dewptf', 'Dew point', '°F'),
    measurement('feelslike', 'Feels like', '°F'), measurement('humidity', 'Humidity', '%'),
    measurement('battout', 'Battery (reported)', ''),
    ...temperatureRows('tempf')
  ], 'tempf');
  section('Wind', [
    measurement('windspeedmph', 'Speed', ' mph'), measurement('windgustmph', 'Gust', ' mph'),
    measurement('maxdailygust', 'Peak gust today', ' mph'), measurement('winddir', 'Direction', '°')
  ]);
  section('Rainfall', [
    measurement('rainratein', latest.rainRateEstimated ? 'Rate (1-hour avg.)' : 'Rate', ' in/hr'), measurement('hourlyrainin', 'Last hour', ' in'),
    measurement('dailyrainin', 'Today', ' in'), measurement('eventrainin', 'Event', ' in'),
    measurement('weeklyrainin', 'This week', ' in'), measurement('monthlyrainin', 'This month', ' in'),
    measurement('yearlyrainin', 'This year', ' in')
  ]);
  section('Pressure', [
    measurement('baromrelin', 'Relative', ' inHg'), measurement('baromabsin', 'Absolute', ' inHg')
  ]);
  section(sensorNames.indoor ?? 'Indoor', [
    measurement('tempinf', 'Temperature', '°F'), measurement('humidityin', 'Humidity', '%'),
    measurement('dewptinf', 'Dew point', '°F'), measurement('feelslikein', 'Feels like', '°F'),
    measurement('battin', 'Battery (reported)', ''),
    ...temperatureRows('tempinf')
  ], 'tempinf');
  section('Solar', [
    measurement('uv', 'UV index', ''), measurement('solarradiation', 'Solar radiation', ' W/m²')
  ]);

  // Include archive-only channels so high/low summaries survive missing current readings.
  const channels = new Set<string>();
  for (const key of [...Object.keys(values), ...Object.keys(temperatureRanges)]) {
    const channel = /^temp([0-9]+)f$|^humidity([0-9]+)$/.exec(key);
    if (channel) channels.add(channel[1] ?? channel[2]);
  }
  for (const channel of [...channels].sort((a, b) => Number(a) - Number(b))) {
    section(sensorNames['channel-' + channel] ?? 'Sensor ' + channel, [
      measurement('temp' + channel + 'f', 'Temperature', '°F'),
      measurement('humidity' + channel, 'Humidity', '%'),
      measurement('dewpt' + channel + 'f', 'Dew point', '°F'),
      measurement('heatindex' + channel + 'f', 'Heat index', '°F'),
      measurement('batt' + channel, 'Battery (reported)', ''),
      ...temperatureRows('temp' + channel + 'f')
    ], 'temp' + channel + 'f');
  }

  if (sections.childElementCount) quickView.replaceChildren(sections);
  else quickView.textContent = 'No readings available.';
}
