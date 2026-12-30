/**
 * Exercises the dashboard in jsdom with the real page, Bootstrap, and dashboard
 * scripts. API responses and browser-only drawing facilities are simulated;
 * these tests verify behavior and DOM state rather than visual layout.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const assets = new URL('../../../src/MJCS.StationView.Web/wwwroot/', import.meta.url);
// Coverage runs load individual compiled TypeScript files in tsconfig order
// so source maps attribute execution correctly; regular runs use the shipped bundle.
const files = process.env.NODE_V8_COVERAGE
  ? JSON.parse(readFileSync(new URL('../tsconfig.json', assets), 'utf8')).files.map(file =>
      new URL('../../.coverage-build/' + file.split('/').at(-1).replace(/\.ts$/, '.js'), import.meta.url))
  : [new URL('weather-dashboard.js', assets)];
const page = readFileSync(new URL('index.html', assets), 'utf8');
const scripts = [new URL('vendor/bootstrap/bootstrap.bundle.min.js', assets), ...files].map(file => ({ source: readFileSync(file, 'utf8'), filename: fileURLToPath(file) }));
// Fixed observation time keeps history, freshness, and fixture comparisons repeatable.
const stamp = 1795128000;

/**
 * Creates a fresh weather snapshot with outdoor and indoor readings, history,
 * persisted rainfall totals, and temperature extrema. Tests may mutate their
 * own snapshot without sharing state with other dashboard instances.
 * @returns {object} Weather data consumed by the simulated API routes.
 */
function fixture() {
  const metrics = {
    tempf: 62.5, feelslike: 62, dewptf: 54, humidity: 75, battout: 1,
    windspeedmph: 2, windgustmph: 4, winddir: 250, maxdailygust: 10,
    dailyrainin: 1.2, hourlyrainin: .2, eventrainin: 1.2, rainratein: .2,
    baromrelin: 29.781, baromabsin: 29.42, uv: 1, solarradiation: 50,
    tempinf: 68, humidityin: 45, dewptinf: 46, feelslikein: 67,
    temp1f: 72, humidity1: 55, dewpt1f: 55, heatindex1f: 71, batt1: 1
  };
  const latest = { time: stamp, received: stamp, metrics, rainRateEstimated: true };
  return {
    latest,
    history: [
      { time: stamp - 60, received: stamp - 60, metrics: { ...metrics, tempf: 60 }, rainRateEstimated: false },
      latest
    ],
    sensorNames: { 'channel-1': 'Bedroom' },
    rainfallTotals: { week: 1.5, month: 2.6, year: 10.3 },
    temperatureRanges: { tempf: { today: { low: 56, high: 64 }, year: { low: 40, high: 90 } },
      temp1f: { today: { low: 68, high: 72 } } },
    bucketSeconds: 0, staleAfterSeconds: 180, uploadIntervalSeconds: 60
  };
}

/**
 * Creates archive data with a missing calendar day and 101 rows on one day.
 * The gaps, mixed metric keys, and row count exercise date availability,
 * metric filtering, and pagination boundaries.
 * @returns {object} Available dates, aggregate statistics, and rows keyed by date.
 */
function tableFixture() {
  const stat = { average: 60, high: 70, highTime: stamp, low: 50, lowTime: stamp - 60 };
  return {
    dates: ['2026-10-31', '2026-11-01', '2026-11-03'],
    summary: { count: 102, metrics: { tempf: stat, humidity: stat, rainratein: stat, batt1: stat, windchillf: stat, mystery: stat } },
    days: [
      { date: '2026-11-01', statistics: { count: 1, metrics: { tempf: stat } } },
      { date: '2026-11-03', statistics: { count: 101, metrics: { tempf: stat, humidity: stat, rainratein: stat } } }
    ],
    rows: {
      '2026-11-03': Array.from({ length: 101 }, (_, index) => ({
        time: stamp + index * 60, received: stamp + index * 60,
        metrics: { tempf: 60 + index / 10, humidity: 50, rainratein: .1 }, rainRateEstimated: index === 0
      })),
      '2026-11-01': [{ time: stamp, received: stamp, metrics: { tempf: 60 } }]
    }
  };
}
/**
 * Opens an isolated dashboard and registers window cleanup with the test runner.
 * Installs browser stubs before executing scripts, records API calls, and serves
 * cloned responses so client mutations do not alter the fixture accidentally.
 * @param {import("node:test").TestContext} t Test context responsible for cleanup.
 * @param {object} [options] Initial data and simulated browser capabilities.
 * @param {object} [options.snapshot] Initial weather data; defaults to fixture().
 * @param {Object<string, string>} [options.storage] Initial localStorage entries.
 * @param {boolean} [options.reducedMotion=false] Simulated motion preference.
 * @param {boolean} [options.blockedStorage=false] Whether localStorage access throws.
 * @param {string} [options.missingElement] Selector to remove before initialization.
 * @returns {object} DOM, captured calls/animations/warnings, poll trigger, data and
 * failure setters, and an evaluator for expressions in the dashboard VM context.
 */
function openDashboard(t, { snapshot, storage = {}, reducedMotion = false, blockedStorage = false, missingElement } = {}) {
  const dom = new JSDOM(page, { url: 'http://stationview.test/', runScripts: 'outside-only' });
  const window = dom.window;
  const document = window.document;
  const calls = [];
  const animations = [];
  const warnings = [];
  let poll;
  let data = snapshot ?? fixture();
  let failure;
  t.after(() => window.close());

  for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);
  if (blockedStorage) {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage disabled'); } });
  }
  if (missingElement) document.querySelector(missingElement).remove();
  // Mock the drawing library boundary; actual canvas appearance is verified in Edge.
  window.RadialGauge = class {
    constructor(options) { this.options = options; }
    draw() { return this; }
    update(options) { Object.assign(this.options, options); return this; }
  };
  window.console.warn = (...args) => warnings.push(args[0]);
  window.matchMedia = () => ({ matches: reducedMotion });
  // Capture polling instead of scheduling real timers; the header clock is inert.
  window.setInterval = (callback, delay) => { assert([1000, 15000].includes(delay)); if (delay === 15000) poll = callback; };
  window.HTMLElement.prototype.animate = function () { animations.push(this); return {}; };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event('close'));
  };
  window.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({
    width: 800, height: 280, left: 0, right: 800, top: 0, bottom: 280
  });
  // Supply text measurements and no-op drawing methods for chart behavior tests.
  window.HTMLCanvasElement.prototype.getContext = () => new Proxy({
    measureText: value => ({ width: String(value).length * 7 })
  }, { get: (target, key) => target[key] ?? (() => {}) });

  // Route dashboard requests locally, retaining request details for assertions.
  // Failure may affect every request or only URLs selected by a predicate.
  window.fetch = async (url, options) => {
    calls.push({ url, options });
    if (failure === true || (typeof failure === 'function' && failure(url))) return { ok: false };
    if (url === '/api/settings/location' && options.method === 'PUT') {
      const location = JSON.parse(options.body);
      data.location = location.latitude === null ? null : location;
      return { ok: true };
    }
    if (url === '/api/settings' && options.method === 'PUT') {
      data.stationModel = JSON.parse(options.body).model;
      return { ok: true };
    }
    if (options.method === 'PUT') {
      const sensor = decodeURIComponent(url.split('/').at(-1));
      const name = JSON.parse(options.body).name;
      if (name) data.sensorNames[sensor] = name;
      else delete data.sensorNames[sensor];
      return { ok: true };
    }
    const path = new URL(url, window.location.href);
    let body = data;
    if ((path.pathname === '/api/forecast' || path.pathname === '/api/forecast/hourly')) {
      body = (path.pathname.endsWith('/hourly') ? data.hourlyForecast : data.forecast) ?? { status: 'location-required', fetchedAt: null, updatedAt: null, periods: [] };
    } else if (path.pathname === '/api/weather/current') {
      body = { isDaytime: data.isDaytime, location: data.location, latest: data.latest, sensorNames: data.sensorNames, stationModel: data.stationModel, until: stamp + 30,
        staleAfterSeconds: data.staleAfterSeconds, uploadIntervalSeconds: data.uploadIntervalSeconds };
    } else if (path.pathname === '/api/weather/summary') {
      body = { archiveStatistics: data.archiveStatistics, rainfallTotals: data.rainfallTotals, temperatureRanges: data.temperatureRanges,
        metricKeys: [...new Set(data.history.flatMap(point => Object.keys(point.metrics)))] };
    } else if (path.pathname === '/api/weather/history') {
      const keys = path.searchParams.get('metrics').split(',');
      body = { until: stamp + 30, bucketSeconds: data.bucketSeconds, staleAfterSeconds: data.staleAfterSeconds,
        history: data.history.flatMap(point => {
          const metrics = Object.fromEntries(keys.filter(key => key in point.metrics).map(key => [key, point.metrics[key]]));
          return Object.keys(metrics).length ? [{ time: point.time, metrics, rainRateEstimated: point.rainRateEstimated }] : [];
        }) };
    } else if (path.pathname === '/api/weather/dates') {
      body = { dates: (data.grid ?? tableFixture()).dates, timeZone: 'America/Los_Angeles' };
    } else if (path.pathname === '/api/weather/table') {
      const grid = data.grid ?? tableFixture();
      body = { summary: grid.summary, days: grid.days.filter(day => day.date >= path.searchParams.get('start') && day.date <= path.searchParams.get('end')) };
    } else if (path.pathname === '/api/weather/table/day') {
      body = (data.grid ?? tableFixture()).rows[path.searchParams.get('date')] ?? [];
    } else {
      assert.fail('Unexpected weather API request: ' + url);
    }
    return { ok: true, json: async () => structuredClone(body) };
  };

  for (const script of scripts) {
    vm.runInContext(script.source, dom.getInternalVMContext(), { filename: script.filename });
  }
  return { window, document, calls, animations, warnings, poll: () => poll(),
    setData: value => { data = value; }, setFailure: value => { failure = value; },
    evaluate: expression => vm.runInContext(expression, dom.getInternalVMContext()) };
}

test('forecast defaults visible, groups day/night, handles stale and offline cache, and remembers visibility', async t => {
  const { document, window, evaluate, setData, setFailure, calls } = openDashboard(t);
  await nextTurn();
  assert.match(document.querySelector('#forecast-status').textContent, /Set the station location/);
  assert.equal(document.querySelector('#forecast').hidden, false);
  const now = new Date();
  const period = (day, daytime, condition = 'Sunny') => {
    const start = new Date(now.getTime() + day * 86400000);
    return { name: daytime ? 'Day ' + day : 'Tonight', startTime: start.toISOString(), endTime: new Date(start.getTime() + 43200000).toISOString(),
      isDaytime: daytime, temperature: daytime ? 65 : 48, temperatureUnit: 'F', windSpeed: '5 mph', windDirection: 'W',
      shortForecast: condition, detailedForecast: 'Forecast detail ' + day, probabilityOfPrecipitation: { value: day === 2 ? null : 20 } };
  };
  const forecast = { status: 'ready', fetchedAt: now.toISOString(), updatedAt: now.toISOString(), periods: [
    period(-2, true), period(0, true), period(0, false), period(1, true, 'Rain likely'), period(2, false, 'Clear'),
    period(3, true, 'Cloudy'), period(4, true, 'Partly sunny'), period(5, true, 'Thunderstorms'), period(6, true), period(7, true)] };
  const data = fixture(); data.forecast = forecast; setData(data);
  await evaluate('refreshForecast(true)');
  assert.equal(document.querySelectorAll('.forecast-day').length, 7);
  assert.equal(document.querySelectorAll('#forecast-table-body tr').length, 7);
  assert.equal(document.querySelectorAll('#forecast-table-head th').length, 6);
  document.querySelectorAll('#forecast-table-body button')[1].click();
  const firstPeriod = forecast.periods[1];
  const expectedDate = Number(firstPeriod.startTime.slice(5, 7)) + '/' + Number(firstPeriod.startTime.slice(8, 10));
  assert.match(document.querySelector('.forecast-day-name').textContent, new RegExp(' ' + expectedDate + '$'));
  assert.equal(document.querySelector('.forecast-row-date').textContent, expectedDate);
  assert.match(document.querySelector('#forecast-detail').textContent, /Forecast detail 1/);
  assert.equal(document.querySelectorAll('.forecast-day')[1].getAttribute('aria-pressed'), 'true');
  document.querySelectorAll('.forecast-day')[0].click();
  assert.match(document.querySelector('#forecast-days').textContent, /Low 48°F/);
  assert.match(document.querySelector('#forecast-days').textContent, /Rain chance unavailable/);
  assert.match(document.querySelector('#forecast-detail').textContent, /Forecast detail 0/);
  document.querySelectorAll('.forecast-day')[1].click();
  assert.match(document.querySelector('#forecast-detail').textContent, /Forecast detail 1/);
  await evaluate('refreshForecast(true)');
  assert.match(document.querySelector('#forecast-detail').textContent, /Forecast detail 1/);
  forecast.status = 'stale'; setData(data);
  await evaluate('refreshForecast(true)');
  assert.match(document.querySelector('#forecast-status').textContent, /Cached forecast/);
  setFailure(url => url === '/api/forecast');
  await evaluate('refreshForecast(true)');
  assert.match(document.querySelector('#forecast-status').textContent, /Offline/);
  assert.equal(document.querySelectorAll('.forecast-day').length, 7);
  const checkbox = document.querySelector('#show-forecast');
  checkbox.checked = false; checkbox.dispatchEvent(new window.Event('change'));
  assert.equal(document.querySelector('#forecast').hidden, true);
  assert.equal(window.localStorage.getItem('stationview-show-forecast'), 'false');
  const count = calls.length;
  await evaluate('refreshForecast(true)');
  assert.equal(calls.length, count);
  checkbox.checked = true; checkbox.dispatchEvent(new window.Event('change'));
  await nextTurn();
  assert.equal(document.querySelector('#forecast').hidden, false);
  setFailure(false); forecast.status = 'unavailable'; forecast.periods = []; setData(data);
  await evaluate('refreshForecast(true)');
  assert.match(document.querySelector('#forecast-status').textContent, /Forecast unavailable/);
  const before = calls.length;
  await evaluate('refreshForecast()');
  assert.equal(calls.length, before);
  // A second cache read yields while a request is already pending.
  await Promise.all([evaluate('refreshForecast(true)'), evaluate('refreshForecast(true)')]);
});

test('hourly forecast pages station-local hours and persists the selected view independently of daily cache', async t => {
  const data = fixture();
  const start = new Date(Date.now() + 3600000);
  data.hourlyForecast = { status: 'ready', fetchedAt: start.toISOString(), updatedAt: start.toISOString(), periods:
    Array.from({ length: 17 }, (_, index) => ({ name: '', startTime: new Date(start.getTime() + index * 3600000).toISOString(),
      endTime: new Date(start.getTime() + (index + 1) * 3600000).toISOString(), isDaytime: true, temperature: 62 + index,
      temperatureUnit: 'F', shortForecast: 'Sunny', detailedForecast: '', windSpeed: '5 mph', windDirection: 'W',
      probabilityOfPrecipitation: { value: 10 } })) };
  const { document, window, evaluate, setFailure, setData, calls } = openDashboard(t, { snapshot: data });
  await nextTurn();
  document.querySelector('[data-forecast-view="hourly"]').click();
  await nextTurn();
  assert.equal(window.localStorage.getItem('stationview-forecast-view'), 'hourly');
  assert.equal(document.querySelector('#forecast-navigation').hidden, false);
  assert.match(document.querySelector('#forecast-hours-label').textContent, /station time/);
  assert.equal(document.querySelectorAll('.forecast-day').length, 7);
  assert.match(document.querySelector('#forecast-days').textContent, /W 5 mph/);
  assert.equal(document.querySelectorAll('#forecast-table-head th').length, 5);
  assert.match(document.querySelector('#forecast-table-body').textContent, /W 5 mph/);
  assert.match(document.querySelector('#forecast-detail').textContent, /Sunny/);
  assert.equal(document.querySelector('#forecast-earlier').disabled, true);
  document.querySelector('#forecast-later').click();
  assert.match(document.querySelector('#forecast-days').textContent, /69°F/);
  document.querySelector('#forecast-later').click();
  assert.equal(document.querySelectorAll('.forecast-day').length, 3);
  assert.equal(document.querySelector('#forecast-later').disabled, true);
  document.querySelector('#forecast-earlier').click();
  assert.equal(document.querySelectorAll('.forecast-day').length, 7);
  setFailure(url => url === '/api/forecast/hourly');
  await evaluate('refreshForecast(true)');
  assert.match(document.querySelector('#forecast-status').textContent, /Offline/);
  document.querySelector('[data-forecast-view="daily"]').click();
  await nextTurn();
  assert.equal(document.querySelector('#forecast-navigation').hidden, true);
  const before = calls.length;
  document.querySelector('[data-forecast-view="hourly"]').click();
  await nextTurn();
  assert.equal(calls.length, before);
  setFailure(false);
  data.hourlyForecast.periods = []; setData(data);
  await evaluate('refreshForecast(true)');
  assert.equal(document.querySelector('#forecast-later').disabled, true);
  assert.equal(document.querySelector('#forecast-earlier').disabled, true);
});

test('saved hourly preference works with offline loading and ignores responses for a previous view', async t => {
  const { document, window, evaluate } = openDashboard(t, { storage: { 'stationview-forecast-view': 'hourly' } });
  await nextTurn();
  assert.equal(document.querySelector('[data-forecast-view="hourly"]').getAttribute('aria-pressed'), 'true');
  const requests = [];
  window.fetch = () => new Promise(resolve => { requests.push(resolve); });
  const old = evaluate('refreshForecast(true)');
  document.querySelector('[data-forecast-view="daily"]').click();
  requests[0]({ ok: true, json: async () => ({ status: 'unavailable', fetchedAt: null, updatedAt: null, periods: [] }) });
  await old;
  assert.match(document.querySelector('#forecast-status').textContent, /Loading/);
  requests[1]({ ok: true, json: async () => ({ status: 'location-required', periods: [] }) });
  await nextTurn();
  assert.match(document.querySelector('#forecast-status').textContent, /Set the station location/);
  const failing = evaluate('refreshForecast(true)');
  document.querySelector('[data-forecast-view="hourly"]').click();
  requests[2]({ ok: false });
  await failing;
  assert.match(document.querySelector('#forecast-status').textContent, /Forecast unavailable/);
});

test('forecast remains usable when browser storage and initial network access fail', async t => {
  const { document, window, evaluate, setFailure } = openDashboard(t, { blockedStorage: true });
  await nextTurn();
  setFailure(url => url === '/api/forecast');
  evaluate('forecastFeeds.daily.data = undefined');
  await evaluate('refreshForecast(true)');
  assert.match(document.querySelector('#forecast-status').textContent, /Forecast unavailable/);
  const checkbox = document.querySelector('#show-forecast');
  checkbox.checked = false; checkbox.dispatchEvent(new window.Event('change'));
  assert.equal(document.querySelector('#forecast').hidden, true);
  document.querySelector('[data-forecast-view="hourly"]').click();
  await nextTurn();
});

test('saved forecast visibility hides the section on startup', async t => {
  const { document } = openDashboard(t, { storage: { 'stationview-show-forecast': 'false' } });
  await nextTurn();
  assert.equal(document.querySelector('#forecast').hidden, true);
});

test('rainfall prioritizes active rain rate and preserves daily totals in both views', async t => {
  const snapshot = fixture();
  const { document, evaluate, setData } = openDashboard(t, { snapshot });
  await nextTurn();
  const tile = () => document.querySelector('[data-widget-key="dailyrainin"]');
  assert.match(tile().querySelector('.tile-value').textContent, /0.2 in\/hr/);
  assert.match(tile().textContent, /1-hour average/);
  assert.match(tile().querySelector('.rain-columns').textContent, /1.2 in/);
  snapshot.latest.rainRateEstimated = false;
  snapshot.latest.metrics.rainratein = .04; setData(snapshot);
  await evaluate('refresh(true)');
  assert.match(tile().querySelector('.tile-value').textContent, /<0.1 in\/hr/);
  assert.match(tile().textContent, /Current rain rate/);
  evaluate("selectWeatherView('compact')");
  assert.match(tile().querySelector('.tile-details').textContent, /Rain today1.2 in/);
  snapshot.latest.metrics.rainratein = 0; setData(snapshot);
  await evaluate('refresh(true)');
  assert.equal(tile().querySelector('.tile-value').textContent, '1.2 in');
  assert.equal(tile().querySelector('.rain-rate-caption'), null);
  delete snapshot.latest.metrics.rainratein; setData(snapshot);
  await evaluate('refresh(true)');
  assert.equal(tile().querySelector('.tile-value').textContent, '1.2 in');
});

test('history legend toggles plotted measurements and retains choices on refresh', async t => {
  const { document, window, evaluate } = openDashboard(t);
  await nextTurn();
  const legendButton = key => document.querySelector('#chart-legend button[data-series="' + key + '"]');
  legendButton('tempf').click();
  assert.equal(legendButton('tempf').getAttribute('aria-pressed'), 'false');
  assert.equal(document.activeElement, legendButton('tempf'));
  document.querySelector('#chart').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home' }));
  assert.doesNotMatch(document.querySelector('#chart-tooltip').textContent, /Outdoor temperature:/);
  await evaluate('refresh(true)');
  assert.equal(legendButton('tempf').getAttribute('aria-pressed'), 'false');
  legendButton('feelslike').click();
  legendButton('dewptf').click();
  assert.equal(document.querySelector('#chart').hidden, true);
  assert.match(document.querySelector('#chart-summary').textContent, /All measurements hidden/);
  legendButton('tempf').click();
  assert.equal(document.querySelector('#chart').hidden, false);
  assert.equal(legendButton('tempf').getAttribute('aria-pressed'), 'true');
});

test('full dashboard loads readings and widgets, opens chart points, and changes history series', async t => {
  const { document, window } = openDashboard(t);
  await nextTurn();
  assert.match(document.querySelector('#status').textContent, /Last reading/);
  assert(document.querySelector('.full-view-group > #quick-view-title.widget-group-title'));
  assert.match(document.querySelector('#visual-conditions').textContent, /29\.8 inHg/);
  assert.match(document.querySelector('#quick-view-readings').textContent, /Bedroom/);
  assert.match(document.querySelector('#quick-view-readings').textContent, /10\.3 in/);
  assert.match(document.querySelector('#chart-legend').textContent, /Feels like/);

  const canvas = document.querySelector('#chart');
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home' }));
  assert.match(document.querySelector('#chart-tooltip').textContent, /Outdoor temperature: 60°F/);
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
  assert.match(document.querySelector('#chart-tooltip').textContent, /62\.5°F/);
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(document.querySelector('#chart-tooltip').hidden, true);

  const measurement = document.querySelector('#metric');
  measurement.value = 'tempinf';
  measurement.dispatchEvent(new window.Event('change'));
  await nextTurn();
  assert.match(measurement.selectedOptions[0].text, /Indoor temperature, feels like & dew point/);
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End' }));
  const indoorTooltip = document.querySelector('#chart-tooltip').textContent;
  assert.match(indoorTooltip, /Indoor temperature: 68°F/);
  assert.match(indoorTooltip, /Indoor feels like: 67°F/);
  assert.match(indoorTooltip, /Indoor dew point: 46°F/);

  measurement.value = 'baromrelin';
  measurement.dispatchEvent(new window.Event('change'));
  await nextTurn();
  assert.equal(measurement.selectedOptions[0].text, 'Absolute & relative pressure');
  assert.equal(measurement.querySelector('option[value="baromabsin"]'), null);
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End' }));
  const pressureTooltip = document.querySelector('#chart-tooltip').textContent;
  assert.match(pressureTooltip, /Relative pressure: 29\.8 inHg/);
  assert.match(pressureTooltip, /Absolute pressure: 29\.4 inHg/);

  measurement.value = 'dailyrainin';
  measurement.dispatchEvent(new window.Event('change'));
  await nextTurn();
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End' }));
  assert.match(document.querySelector('#chart-tooltip').textContent, /Rain rate \(1-hour avg\.\): 0\.2 in\/hr/);
  canvas.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 0, clientY: 100 }));
  assert.equal(document.querySelector('#chart-tooltip').hidden, true);
  canvas.dispatchEvent(new window.MouseEvent('pointerdown', { clientX: 715, clientY: 100 }));
  assert.equal(document.querySelector('#chart-tooltip').hidden, false);
  canvas.dispatchEvent(new window.MouseEvent('pointerleave'));
  assert.equal(document.querySelector('#chart-tooltip').hidden, true);
  window.dispatchEvent(new window.Event('resize'));
});

test('full dashboard handles configuration, sensor names, view choices, and independent time ranges', async t => {
  const { document, window, calls } = openDashboard(t);
  await nextTurn();
  const dialog = document.querySelector('#configuration');
  document.querySelector('#open-configuration').click();
  assert(dialog.open);
  const form = document.querySelector('#sensor-names');
  const sensor = form.querySelector('select');
  const input = form.querySelector('input');
  sensor.value = 'channel-1';
  sensor.dispatchEvent(new window.Event('change'));
  assert.equal(input.value, 'Bedroom');
  input.value = ' Guest room ';
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  await nextTurn();
  assert.match(document.querySelector('#quick-view-readings').textContent, /Guest room/);
  assert.equal(JSON.parse(calls.find(call => call.options.method === 'PUT').options.body).name, 'Guest room');
  input.value = '';
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  await nextTurn();
  assert.match(document.querySelector('#sensor-name-status').textContent, /Default sensor name restored/);

  const widgets = document.querySelector('#widget-range');
  widgets.value = '72';
  widgets.dispatchEvent(new window.Event('change'));
  await nextTurn();
  assert.match(calls.at(-1).url, /^\/api\/weather\/history\?hours=72&metrics=/);

  dialog.querySelector('[data-close-configuration]').click();
  assert.equal(dialog.open, false);
  assert.equal(document.activeElement.id, 'open-configuration');
  document.querySelector('[data-weather-view="compact"]').click();
  assert.equal(document.querySelector('#visual-conditions').dataset.weatherView, 'compact');
  assert.equal(window.localStorage.getItem('weather-view'), 'compact');
  document.querySelector('[data-weather-view="graphical"]').click();
  const range = document.querySelector('#range');
  range.value = '8760';
  range.dispatchEvent(new window.Event('change'));
  await nextTurn();
  assert.match(calls.at(-1).url, /^\/api\/weather\/history\?hours=8760&metrics=/);
  assert.equal(widgets.value, '72');
  for (const [rangeValue, query] of [['0.25', 'minutes=15'], ['0.5', 'minutes=30'], ['1', 'hours=1']]) {
    range.value = rangeValue;
    range.dispatchEvent(new window.Event('change'));
    await nextTurn();
    assert(calls.at(-1).url.startsWith('/api/weather/history?' + query + '&metrics='));
    assert.equal(widgets.value, '72');
  }
});

test('full dashboard refreshes by timer and by button, animates changes, and handles failure', async t => {
  const { document, calls, animations, poll, setData, setFailure } = openDashboard(t);
  await nextTurn();
  const currentRequests = () => calls.filter(call => call.url === '/api/weather/current').length;
  assert.equal(currentRequests(), 1);
  const updated = fixture();
  updated.latest.time += 10;
  updated.latest.received += 10;
  updated.latest.metrics.tempf = 65;
  poll();
  await nextTurn();
  assert.equal(currentRequests(), 2);
  setData(updated);
  const button = document.querySelector('#refresh-weather');
  button.click();
  assert.equal(button.getAttribute('aria-busy'), 'true');
  await nextTurn();
  assert.equal(button.hasAttribute('aria-busy'), false);
  assert(document.querySelector('main').classList.contains('refresh-feedback'));
  assert(animations.some(node => node.id === 'tempf'));
  assert(animations.some(node => node.className === 'chart-update-ring'));
  setFailure(true);
  button.click();
  await nextTurn();
  assert.match(document.querySelector('#status').textContent, /Could not refresh/);
});

test('full dashboard shows empty states and respects reduced motion and saved view', async t => {
  const { document, animations, setData, poll } = openDashboard(t, {
    snapshot: { ...fixture(), latest: null, history: [], sensorNames: {} },
    storage: { 'weather-view': 'compact', 'widget-range': '6' },
    reducedMotion: true
  });
  await nextTurn();
  assert.match(document.querySelector('#status').textContent, /Waiting for the first/);
  assert.equal(document.querySelector('#chart').hidden, true);
  assert.equal(document.querySelector('#visual-conditions').dataset.weatherView, 'compact');
  assert.equal(document.querySelector('#widget-range').value, '6');
  setData(fixture());
  poll();
  await nextTurn();
  document.querySelector('#refresh-weather').click();
  await nextTurn();
  assert.equal(animations.length, 0);
  assert(document.querySelector('main').classList.contains('refresh-feedback'));
});

test('dashboard handles blocked storage, widget request failures, and sparse charts', async t => {
  const dashboard = openDashboard(t, { blockedStorage: true });
  const { document, window, warnings } = dashboard;
  await nextTurn();
  document.querySelector('[data-weather-view="compact"]').click();
  assert.equal(document.querySelector('#visual-conditions').dataset.weatherView, 'compact');
  document.querySelector('[data-weather-view="graphical"]').click();
  document.querySelector('[data-metric="humidity"]').click();
  await nextTurn();
  assert.equal(document.activeElement.id, 'metric');
  assert.match(document.querySelector('#chart-summary').textContent, /Range/);

  dashboard.setFailure(true);
  const widgetRange = document.querySelector('#widget-range');
  widgetRange.value = '6';
  widgetRange.dispatchEvent(new window.Event('change'));
  const form = document.querySelector('#sensor-names');
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  await nextTurn();
  assert.match(warnings.join(' '), /Could not refresh widget trends/);
  assert.match(document.querySelector('#sensor-name-status').textContent, /Could not save/);

  dashboard.setFailure(false);
  const sparse = fixture();
  sparse.latest.time += 5;
  sparse.history = [sparse.latest];
  dashboard.setData(sparse);
  dashboard.poll();
  await nextTurn();
  assert.match(document.querySelector('#chart-summary').textContent, /1 timestamps/);
  const noMetrics = { ...fixture(), temperatureRanges: {}, rainfallTotals: { week: null, month: null, year: null } };
  noMetrics.latest = { ...noMetrics.latest, metrics: {} };
  noMetrics.history = [];
  dashboard.setData(noMetrics);
  document.querySelector('#refresh-weather').click();
  await nextTurn();
  assert.equal(document.querySelector('#quick-view-readings').textContent, 'No readings available.');
});

test('dashboard fails explicitly when a required element is missing', t => {
  assert.throws(() => openDashboard(t, { missingElement: '#visual-conditions' }),
    /Missing dashboard element: #visual-conditions/);
});

test('measurement categories and entries stay sorted as sensors are renamed', async t => {
  const snapshot = fixture();
  snapshot.latest.metrics.temp2f = 58;
  snapshot.latest.metrics.humidity2 = 44;
  snapshot.sensorNames['channel-2'] = 'Attic';
  const { document, window } = openDashboard(t, { snapshot });
  await nextTurn();

  const selector = document.querySelector('#metric');
  const groups = [...selector.querySelectorAll('optgroup')];
  assert.deepEqual(groups.map(group => group.label),
    ['Additional sensors', 'Indoor', 'Outdoor', 'Pressure', 'Rainfall', 'Solar', 'Wind']);
  assert.equal(selector.value, 'tempf');
  assert.equal(selector.querySelector('option[value="feelslikein"]'), null);
  assert.equal(selector.querySelector('option[value="windgustmph"]'), null);
  assert.equal(selector.querySelector('option[value="rainratein"]'), null);

  const labels = group => [...group.querySelectorAll('option')].map(option => option.text);
  const alphabetic = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  for (const group of groups) {
    assert.deepEqual(labels(group), [...labels(group)].sort(alphabetic.compare));
  }
  assert.match(labels(groups[0])[0], /^Attic/);

  selector.value = 'temp1f';
  const form = document.querySelector('#sensor-names');
  form.querySelector('select').value = 'channel-1';
  form.querySelector('input').value = 'Aardvark';
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  await nextTurn();
  assert.match(labels(groups[0])[0], /^Aardvark/);
  assert.equal(selector.value, 'temp1f');
});

test('polling sends only current conditions for unchanged readings and chart requests are scoped', async t => {
  const dashboard = openDashboard(t);
  const { document, window, calls } = dashboard;
  await nextTurn();

  const initialHistory = calls.filter(call => call.url.startsWith('/api/weather/history?'));
  const keys = call => new URL(call.url, 'http://stationview.test/').searchParams.get('metrics').split(',');
  assert.equal(initialHistory.length, 2);
  assert.deepEqual(keys(initialHistory[0]), ['tempf', 'feelslike', 'dewptf']);
  assert(keys(initialHistory[1]).includes('temp1f'));
  assert(!keys(initialHistory[1]).includes('windspeedmph'));
  assert.equal(calls.filter(call => call.url === '/api/weather/summary').length, 1);

  const initialCount = calls.length;
  dashboard.poll();
  await nextTurn();
  assert.deepEqual(calls.slice(initialCount).map(call => call.url), ['/api/weather/current']);

  const measurement = document.querySelector('#metric');
  measurement.value = 'tempinf';
  measurement.dispatchEvent(new window.Event('change'));
  await nextTurn();
  assert.deepEqual(keys(calls.at(-1)), ['tempinf', 'feelslikein', 'dewptinf']);
  assert.equal(calls.length, initialCount + 2);
});

test('current readings remain visible when chart and summary requests fail', async t => {
  const dashboard = openDashboard(t);
  const { document, window, warnings } = dashboard;
  await nextTurn();

  dashboard.setFailure(url => url.startsWith('/api/weather/history') || url === '/api/weather/summary');
  const range = document.querySelector('#range');
  range.value = '1';
  range.dispatchEvent(new window.Event('change'));
  await nextTurn();
  assert.match(document.querySelector('#chart-summary').textContent, /Could not load chart readings/);
  document.querySelector('#refresh-weather').click();
  await nextTurn();
  assert.match(document.querySelector('#status').textContent, /Last reading/);
  assert(document.querySelector('.full-view-group > #quick-view-title.widget-group-title'));
  assert.match(warnings.join(' '), /Could not refresh weather summaries/);
  assert(!document.querySelector('main').classList.contains('refresh-feedback'));

  dashboard.setFailure(false);
  dashboard.poll();
  await nextTurn();
  assert.equal(document.querySelector('#chart').hidden, false);
});

test('custom sensor names replace default prefixes without adding a widget subtitle', async t => {
  const snapshot = fixture();
  snapshot.sensorNames.indoor = 'Garage';
  const { document, window } = openDashboard(t, { snapshot });
  await nextTurn();

  const tiles = [...document.querySelectorAll('.weather-tile h3')].map(heading => heading.textContent);
  assert(tiles.includes('Garage conditions'));
  assert.equal(tiles.filter(title => title.startsWith('Bedroom')).length, 1);
  assert(tiles.includes('Bedroom conditions'));
  const bedroom = [...document.querySelectorAll('.weather-tile')].find(tile =>
    tile.querySelector('h3').textContent === 'Bedroom conditions');
  assert.equal(bedroom.querySelector('.tile-value').textContent, '72°F');
  for (const detail of ['Bedroom humidity', 'Bedroom dew point', 'Bedroom heat index']) {
    assert([...bedroom.querySelectorAll('dt')].some(term => term.textContent === detail));
  }
  const layout = document.querySelector('#widget-layout-list');
  assert.equal(layout.querySelectorAll('[data-widget-key="temp1f"]').length, 1);
  assert.equal(layout.querySelector('[data-widget-key="humidity1"]'), null);
  assert.equal(layout.querySelector('[data-widget-key="batt1"]'), null);
  assert(!tiles.includes('Indoor conditions'));
  assert(!tiles.some(title => title.startsWith('Sensor 1')));
  assert.equal(document.querySelector('.tile-sensor-name'), null);

  const measurement = document.querySelector('#metric');
  measurement.value = 'tempinf';
  measurement.dispatchEvent(new window.Event('change'));
  await nextTurn();
  assert.equal(measurement.selectedOptions[0].text, 'Garage temperature, feels like & dew point');
  assert.match(document.querySelector('#chart-legend').textContent, /Garage dew point/);
  assert.equal(document.querySelector('option[value="temp1f"]').text, 'Bedroom temperature, heat index & dew point');
  assert.equal(document.querySelector('option[value="heatindex1f"]'), null);
  assert.equal(document.querySelector('option[value="dewpt1f"]'), null);

  measurement.value = 'temp1f';
  measurement.dispatchEvent(new window.Event('change'));
  await nextTurn();
  document.querySelector('#chart').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End' }));
  const bedroomTooltip = document.querySelector('#chart-tooltip').textContent;
  assert.match(bedroomTooltip, /Bedroom temperature: 72°F/);
  assert.match(bedroomTooltip, /Bedroom heat index: 71°F/);
  assert.match(bedroomTooltip, /Bedroom dew point: 55°F/);
});

test('widget layout can be reordered, hidden, restored from browser storage, and reset', async t => {
  const dashboard = openDashboard(t);
  const { document, window, calls } = dashboard;
  const headings = page => [...page.querySelectorAll('.weather-tile h3')].map(node => node.textContent);
  await nextTurn();
  const original = headings(document);
  const key = 'stationview-widget-layout';
  document.querySelector('#open-configuration').click();
  const layout = document.querySelector('#widget-layout-list');
  [...layout.querySelectorAll("[data-widget-key]")].forEach((row, index) => {
    row.getBoundingClientRect = () => ({ top: index * 40, height: 40 });
  });
  window.requestAnimationFrame = () => 1;
  window.cancelAnimationFrame = () => {};
  const handle = layout.querySelector('[data-widget-key="windspeedmph"] .widget-drag-handle');
  const pointer = (type, clientY) => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, clientY });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    handle.dispatchEvent(event);
  };
  pointer('pointerdown', 60);
  pointer('pointermove', 10);
  assert.equal(layout.querySelector("[data-widget-key]").dataset.widgetDrop, 'before');
  pointer('pointercancel', 10);
  assert.equal(layout.querySelector('[data-widget-drop]'), null);
  assert.deepEqual(headings(document), original);
  pointer('pointerdown', 60);
  pointer('pointermove', 10);
  pointer('pointerup', 10);
  assert.equal(layout.querySelector('[data-widget-drop]'), null);

  const reorderWind = key => layout.querySelector("[data-widget-key]").querySelector('.widget-drag-handle')
    .dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  reorderWind('ArrowDown');
  assert.deepEqual(headings(document), original);
  assert.equal(document.activeElement.closest('[data-widget-key]').dataset.widgetKey, 'windspeedmph');
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  assert.equal(headings(document)[0], 'Wind');
  assert.equal(layout.querySelector("[data-widget-key]").dataset.widgetKey, 'windspeedmph');

  const outdoor = layout.querySelector('[data-widget-key="tempf"] input');
  outdoor.click();
  await nextTurn();
  assert(!headings(document).includes('Outdoor temperature'));
  assert(document.querySelector('#metric option[value="tempf"]'));
  const widgetUrl = new URL(calls.at(-1).url, 'http://stationview.test/');
  assert(!widgetUrl.searchParams.get('metrics').split(',').includes('tempf'));
  assert.deepEqual(JSON.parse(window.localStorage.getItem(key)).hidden, ['tempf']);

  const reloaded = openDashboard(t, { storage: { [key]: window.localStorage.getItem(key), 'widget-range': '6' } });
  await nextTurn();
  assert.equal(headings(reloaded.document)[0], 'Wind');
  assert(!headings(reloaded.document).includes('Outdoor temperature'));
  assert.equal(reloaded.document.querySelector('[data-widget-key="tempf"] input').checked, false);

  const reset = reloaded.document.querySelector('#reset-widgets');
  reset.click();
  await nextTurn();
  assert.deepEqual(headings(reloaded.document), original);
  assert.equal(reloaded.window.localStorage.getItem(key), null);
  assert.equal(reloaded.document.querySelector('#widget-range').value, '6');
  assert(reset.disabled);
});

test('hiding every widget leaves History available and skips the widget trend request', async t => {
  const hidden = ['tempf', 'windspeedmph', 'dailyrainin', 'baromrelin', 'humidity', 'tempinf',
    'uv', 'solarradiation', 'temp1f', 'humidity1', 'batt1'];
  const dashboard = openDashboard(t, {
    storage: { 'stationview-widget-layout': JSON.stringify({ order: [], hidden }) }
  });
  await nextTurn();
  assert.equal(dashboard.document.querySelector('#visual-conditions').textContent, 'All widgets are hidden.');
  assert.equal(dashboard.document.querySelector('#chart').hidden, false);
  assert.equal(dashboard.calls.filter(call => call.url.startsWith('/api/weather/history')).length, 1);
});

test('outdoor group retains individual instruments and saves grid column settings', async t => {
  const { document, window } = openDashboard(t);
  await nextTurn();
  const group = document.querySelector('[data-condition-group="outdoor"]');
  assert(group.querySelector('.tile-trace'));
  assert(group.querySelector('.wind-compass'));
  assert.equal(group.querySelectorAll('.rain-column').length, 3);
  assert(group.querySelector('.instrument-track.humidity'));
  assert.equal(group.querySelectorAll('.weather-tile').length, 7);
  assert(!group.textContent.includes('Indoor conditions'));
  const columns = document.querySelector('#outdoor-grid-columns');
  columns.value = '4';
  columns.dispatchEvent(new window.Event('change'));
  assert.equal(document.querySelector('[data-condition-group="outdoor"] .widget-group-grid').style.getPropertyValue('--group-columns'), '4');
  const saved = window.localStorage.getItem('stationview-widget-layout');
  assert.equal(JSON.parse(saved).outdoorColumns, 4);
  const reloaded = openDashboard(t, { storage: { 'stationview-widget-layout': saved } });
  await nextTurn();
  assert.equal(reloaded.document.querySelector('#outdoor-grid-columns').value, '4');
  reloaded.document.querySelector('#reset-widgets').click();
  assert.equal(reloaded.document.querySelector('#outdoor-grid-columns').value, '3');
});
function sendPointer(window, target, type, { x = 0, y = 0, id = 1, button = 0 } = {}) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button, clientX: x, clientY: y });
  Object.defineProperty(event, 'pointerId', { value: id });
  target.dispatchEvent(event);
}

test('configuration dragging clamps position, ignores controls, cancels and recenters on close', async t => {
  const { document, window } = openDashboard(t);
  await nextTurn();
  document.querySelector('#open-configuration').click();
  const dialog = document.querySelector('#configuration');
  const header = dialog.querySelector('.configuration-heading');
  const close = dialog.querySelector('[data-close-configuration]');
  header.setPointerCapture = id => assert.equal(id, 1);
  dialog.getBoundingClientRect = () => ({
    left: parseFloat(dialog.style.left || '100'), top: parseFloat(dialog.style.top || '80'), width: 400, height: 300
  });
  sendPointer(window, header, 'pointermove', { x: 200, y: 200 });
  sendPointer(window, header, 'pointerdown', { button: 2 });
  sendPointer(window, close, 'pointerdown');
  assert.equal(dialog.style.left, '');
  sendPointer(window, header, 'pointerdown', { x: 120, y: 100 });
  sendPointer(window, header, 'pointerdown', { x: 900, y: 700 });
  sendPointer(window, header, 'pointermove', { x: 500, y: 400, id: 2 });
  assert.equal(dialog.style.left, '100px');
  sendPointer(window, header, 'pointermove', { x: 500, y: 400 });
  assert.equal(dialog.style.left, '480px');
  assert.equal(dialog.style.top, '380px');
  sendPointer(window, header, 'pointermove', { x: -10, y: -10 });
  assert.equal(dialog.style.left, '0px');
  sendPointer(window, header, 'pointermove', { x: 2000, y: 2000 });
  assert.equal(dialog.style.left, (window.innerWidth - 400) + 'px');
  sendPointer(window, header, 'pointerup', { id: 2 });
  assert(header.classList.contains('dragging'));
  sendPointer(window, header, 'pointerup');
  assert(!header.classList.contains('dragging'));
  Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });
  window.dispatchEvent(new window.Event('resize'));
  assert.equal(dialog.style.left, '100px');
  assert.equal(dialog.style.top, '100px');
  sendPointer(window, header, 'pointerdown', { x: 120, y: 120 });
  sendPointer(window, header, 'pointercancel');
  assert(!header.classList.contains('dragging'));
  close.click();
  assert.equal(dialog.style.left, '');
  assert.equal(document.activeElement, document.querySelector('#open-configuration'));
});

test('widget dragging auto-scrolls the dialog and Escape cancels without changing saved order', async t => {
  const { document, window } = openDashboard(t, { blockedStorage: true });
  await nextTurn();
  document.querySelector('#open-configuration').click();
  const dialog = document.querySelector('#configuration .configuration-body');
  const list = document.querySelector('#widget-layout-list');
  const rows = [...list.querySelectorAll('[data-widget-key]')];
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () => ({ top: index * 40, height: 40 });
  });
  dialog.getBoundingClientRect = () => ({ top: 0, bottom: 300 });
  let frames = [];
  window.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  window.cancelAnimationFrame = () => {};
  const handle = rows[0].querySelector('.widget-drag-handle');
  const titles = () => [...document.querySelectorAll('.weather-tile h3')].map(node => node.textContent);
  const original = titles();
  sendPointer(window, handle, 'pointerdown', { y: 20 });
  sendPointer(window, handle, 'pointermove', { y: 295 });
  frames.shift()();
  assert.equal(dialog.scrollTop, 8);
  handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.deepEqual(titles(), original);
  frames.shift()();
  sendPointer(window, handle, 'pointerdown', { y: 20 });
  sendPointer(window, handle, 'pointermove', { y: 500 });
  sendPointer(window, handle, 'pointerup', { y: 500 });
  assert.notDeepEqual(titles(), original);
  const columns = document.querySelector('#outdoor-grid-columns');
  columns.value = '2';
  columns.dispatchEvent(new window.Event('change'));
  assert.equal(document.querySelector('.widget-group-grid').style.getPropertyValue('--group-columns'), '2');
});

test('widget title buttons open their measurement history and Full View dates identify extrema', async t => {
  const snapshot = fixture();
  snapshot.temperatureRanges.tempf.year = { low: 40, high: 90, lowDate: '2026-02-01', highDate: '2026-08-20' };
  snapshot.temperatureRanges.tempinf = { month: { low: 60, high: 80, lowDate: '2026-11-01', highDate: '2026-11-10' } };
  const { document } = openDashboard(t, { snapshot });
  await nextTurn();
  assert.equal(document.querySelector('.tile-history'), null);
  const buttons = [...document.querySelectorAll('.widget-title')];
  assert.equal(document.querySelectorAll('.widget-title svg').length, buttons.length);
  for (const button of buttons) {
    button.click();
    await nextTurn();
    assert.equal(document.querySelector('#metric').value, button.dataset.metric);
  }
  const year = [...document.querySelectorAll('#quick-view-readings dl div')].find(row =>
    row.querySelector('dt').textContent === 'Yearly high / low');
  assert.match(year.title, /High on.*2026.*low on.*2026/);
  assert.match(year.getAttribute('aria-label'), /90°F.*40°F/);
});

test('dashboard labels handle exact custom sensor names and uncommon measurement categories', async t => {
  const { evaluate } = openDashboard(t);
  await nextTurn();
  evaluate("sensorNames.indoor = 'Garage'");
  assert.equal(evaluate("displayedMetricLabel('tempinf', 'Indoor')"), 'Garage');
  assert.equal(evaluate("displayedMetricLabel('tempinf', 'Temperature')"), 'Garage · Temperature');
  assert.equal(evaluate("measurementCategory('maxdailygust')"), 'Wind');
  assert.equal(evaluate("measurementCategory('unknown')"), 'Other');
});
test('Full View handles weekly dates and reported rain rates, and naming handles repeated saves', async t => {
  const snapshot = fixture();
  snapshot.latest.rainRateEstimated = false;
  snapshot.temperatureRanges.tempf.week = { low: 50, high: 70, lowDate: '2026-11-15', highDate: '2026-11-16' };
  const { document, window, evaluate } = openDashboard(t, { snapshot });
  await nextTurn();
  const weekly = [...document.querySelectorAll('#quick-view-readings dt')].find(node => node.textContent === 'Weekly high / low');
  assert.match(weekly.parentElement.title, /High on/);
  evaluate("sensorNames.outdoor = 'Garden'");
  assert.equal(evaluate("displayedMetricLabel('tempf', 'Outdoor temperature')"), 'Garden temperature');
  const select = document.querySelector('#sensor-names select');
  select.value = 'channel-1';
  select.dispatchEvent(new window.Event('change'));
  assert.equal(document.querySelector('#sensor-names input').value, 'Bedroom');
  const originalFetch = window.fetch;
  let complete;
  window.fetch = (url, options) => url.includes('sensor-names')
    ? new Promise(resolve => { complete = () => resolve({ ok: true }); }) : originalFetch(url, options);
  const form = document.querySelector('#sensor-names');
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  assert(form.querySelector('button').disabled);
  complete();
  await nextTurn();
  assert(!form.querySelector('button').disabled);
});

test('widget helpers handle sparse history, unsupported fields and reduced graphics capability', async t => {
  const { document, window, evaluate } = openDashboard(t);
  await nextTurn();
  evaluate("discoverWeatherMetrics({ metricKeys: ['unrecognized'], latest: null })");
  assert.equal(evaluate("readingText('unrecognized', 1)"), '1');
  assert.equal(evaluate("readingText('dewptf', 50)"), '50°F');
  assert.equal(evaluate("readingText('no-value', undefined)"), '—');
  evaluate("selectWeatherView('compact')");
  assert.equal(await evaluate('refreshWidgetHistory()'), true);
  evaluate("selectWeatherView('graphical')");
  await nextTurn();
  const group = evaluate("visualGroups.find(group => group.key === 'tempf')");
  const data = { history: [{ time: stamp - 100, metrics: { tempf: 60 } }, { time: stamp, metrics: { tempf: 60 } }],
    until: stamp, hours: 24, staleAfterSeconds: 180 };
  window.testData = data;
  evaluate("drawTrace(document.createElement('canvas'), 'tempf', testData)");
  const original = window.HTMLCanvasElement.prototype.getContext;
  window.HTMLCanvasElement.prototype.getContext = () => null;
  evaluate("drawTrace(document.createElement('canvas'), 'tempf', testData)");
  evaluate('renderChart()');
  window.HTMLCanvasElement.prototype.getContext = original;
  evaluate("makeInstrument({key:'humidity',graphic:'humidity',color:'teal'}, {humidity:60})");
  const humidityGauge = evaluate("makeInstrument({key:'humidity',graphic:'humidity',color:'teal'}, {humidity:160})");
  assert.equal(humidityGauge.querySelector('.gauge-fill').getAttribute('stroke-dasharray'), '100 100');
  const uvGauge = evaluate("makeInstrument({key:'uv',graphic:'uv',color:'gold'}, {uv:20})");
  assert.equal(uvGauge.querySelector('.gauge-pointer').getAttribute('transform'), 'translate(310 28)');
  assert.equal(uvGauge.querySelectorAll('rect').length, 5);
  const missingGauge = evaluate("makeInstrument({key:'uv',graphic:'uv',color:'gold'}, {})");
  assert.equal(missingGauge.querySelector('.gauge-pointer'), null);
  const icon = evaluate("widgetIcon('batt2')");
  assert.equal(icon.tagName, 'svg');
  evaluate("widgetTrendPoints([{time:0,value:1},{time:1000,value:2}],0,3600,180)");
  const title = document.querySelector('.widget-title');
  title.focus();
  evaluate('renderVisualConditions()');
  assert.equal(document.activeElement.dataset.metric, title.dataset.metric);
  const switchButton = document.querySelector('[data-weather-view]');
  switchButton.dataset.weatherView = 'invalid';
  switchButton.click();
  assert.equal(document.querySelector('#visual-conditions').hidden, false);
  assert(group);
});

test('overlapping history and current refreshes discard late responses and busy refresh clicks', async t => {
  const { document, window, evaluate } = openDashboard(t);
  await nextTurn();
  const fetch = window.fetch;
  const queued = [];
  window.fetch = (url, options) => new Promise(resolve => queued.push(async () => resolve(await fetch(url, options))));
  const first = evaluate('refreshWidgetHistory()');
  const second = evaluate('refreshWidgetHistory()');
  await queued.shift()();
  assert.equal(await first, false);
  await queued.shift()();
  assert.equal(await second, true);

  const chartFirst = evaluate('refreshChart()');
  const chartSecond = evaluate('refreshChart()');
  await queued.shift()();
  assert.equal(await chartFirst, false);
  await queued.shift()();
  assert.equal(await chartSecond, true);

  const currentFirst = evaluate('refresh()');
  const currentSecond = evaluate('refresh()');
  await queued.shift()();
  assert.equal(await currentFirst, false);
  await queued.shift()();
  assert.equal(await currentSecond, true);
  const summaryFirst = evaluate('refreshSummary()');
  await evaluate('refreshSummary()');
  await queued.shift()();
  await summaryFirst;
  document.querySelector('#refresh-weather').setAttribute('aria-busy', 'true');
  document.querySelector('#refresh-weather').click();
  assert.equal(queued.length, 0);
  window.fetch = async () => { throw new window.DOMException('Cancelled', 'AbortError'); };
  assert.equal(await evaluate('refreshWidgetHistory()'), false);
  assert.equal(await evaluate('refreshChart()'), false);
  assert.equal(await evaluate('refresh()'), false);
});

test('stored widget layouts handle partial, invalid and blocked browser storage', async t => {
  for (const stored of [{}, { order: null, hidden: null }, { order: ['tempf', 3, 'tempf'] }]) {
    const { document } = openDashboard(t, { storage: { 'stationview-widget-layout': JSON.stringify(stored) } });
    await nextTurn();
    assert(document.querySelector('.widget-group'));
  }
  const { document, evaluate } = openDashboard(t, { blockedStorage: true });
  await nextTurn();
  evaluate("widgetOrder = ['windspeedmph']; renderVisualConditions()");
  document.querySelector('#reset-widgets').click();
  assert.equal(evaluate('widgetOrder.length'), 0);
  assert.equal(evaluate("moveWidget(['tempf'], 'missing', 0, 'Missing')"), false);
  assert.equal(evaluate("moveWidget(['tempf'], 'tempf', -1, 'Temperature')"), false);
  assert.equal(evaluate("moveWidget(['tempf'], 'tempf', 2, 'Temperature')"), false);
  assert.equal(evaluate("moveWidget(['tempf'], 'tempf', 0, 'Temperature')"), false);
});

test('chart selection supports sparse samples, keyboard navigation and narrow canvases', async t => {
  const { document, window, evaluate } = openDashboard(t);
  await nextTurn();
  const canvas = document.querySelector('#chart');
  const key = value => canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, cancelable: true }));
  evaluate('chartPlot = null');
  assert.equal(evaluate('nearestChartPoint(0)'), 0);
  evaluate('showChartPoint(0); updateChartPointer()');
  key('ArrowLeft');
  evaluate('renderChart()');
  key('x');
  key('ArrowLeft');
  key('Escape');
  key('ArrowRight');
  key('ArrowLeft');
  key('ArrowRight');
  key('Home');
  key('End');
  evaluate('chartSelection = null; renderChart()');
  const span = evaluate('({left:chartPlot.left,right:chartPlot.right,top:chartPlot.top,bottom:chartPlot.bottom})');
  sendPointer(window, canvas, 'pointermove', { x: span.left + 20, y: span.top + 10 });
  evaluate('renderChart()');
  sendPointer(window, canvas, 'pointermove', { x: span.right, y: span.top + 10 });
  key('Home');
  evaluate('renderChart()');
  evaluate("readingHighlights.set('tempf', performance.now() - 1000); highlightNewReadings(new Set())");
  assert.equal(evaluate("readingHighlights.has('tempf')"), false);
  canvas.getBoundingClientRect = () => ({ width: 400, height: 200, left: 0, top: 0 });
  Object.defineProperty(window, 'devicePixelRatio', { value: 0, configurable: true });
  for (const bucket of [1800, 3600, 7200]) {
    evaluate('historyWeather.bucketSeconds = ' + bucket + '; renderChart()');
    assert.match(document.querySelector('#chart-summary').textContent, /sampled timestamps/);
  }
  evaluate('historyWeather.bucketSeconds = undefined; renderChart()');
  evaluate('chartPlot.points[0].metrics = {}; showChartPoint(0)');
  const existing = document.querySelector('#metric');
  existing.add(new window.Option('Unknown', 'unknown'));
  existing.value = 'unknown';
  evaluate("historyMetric='unknown'; renderChart()");
});

test('drag ordering handles pointer mismatches, scroll limits, unchanged drops and input focus', async t => {
  const { document, window, evaluate } = openDashboard(t);
  await nextTurn();
  document.querySelector('#open-configuration').click();
  const dialog = document.querySelector('#configuration .configuration-body');
  const list = document.querySelector('#widget-layout-list');
  const rows = [...list.querySelectorAll('[data-widget-key]')];
  rows.forEach((row, index) => { row.getBoundingClientRect = () => ({ top: index * 40, height: 40 }); });
  dialog.getBoundingClientRect = () => ({ top: 0, bottom: 300 });
  const handle = rows[1].querySelector('.widget-drag-handle');
  handle.setPointerCapture = () => {};
  let frame;
  window.requestAnimationFrame = callback => { frame = callback; return 1; };
  window.cancelAnimationFrame = () => {};
  evaluate('finishWidgetDrag(false)');
  sendPointer(window, handle, 'pointermove');
  sendPointer(window, handle, 'pointerup');
  sendPointer(window, handle, 'pointerdown', { button: 2 });
  sendPointer(window, handle, 'pointerdown', { y: 60 });
  sendPointer(window, handle, 'pointerdown', { y: 80 });
  evaluate('renderWidgetLayout(allWeatherTiles())');
  sendPointer(window, handle, 'pointermove', { id: 2 });
  sendPointer(window, handle, 'pointerup', { id: 2 });
  sendPointer(window, handle, 'pointermove', { y: 60 });
  frame();
  assert.equal(dialog.scrollTop, 0);
  sendPointer(window, handle, 'pointermove', { y: 5 });
  frame();
  assert.equal(dialog.scrollTop, -8);
  Object.defineProperty(dialog, 'scrollTop', { get: () => 0, set() {}, configurable: true });
  sendPointer(window, handle, 'pointermove', { y: 295 });
  frame();
  sendPointer(window, handle, 'pointermove', { y: 60 });
  sendPointer(window, handle, 'pointerup', { y: 60 });
  assert.equal(rows[1].classList.contains('widget-dragging'), false);
  const current = list.querySelector('[data-widget-key="windspeedmph"] .widget-drag-handle');
  sendPointer(window, current, 'pointerdown', { y: 60 });
  const section = dialog.querySelector('.widget-layout');
  document.body.append(section);
  sendPointer(window, current, 'pointermove', { y: 299 });
  frame();
  dialog.append(section);
  sendPointer(window, current, 'pointercancel');
  current.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  const input = list.querySelector('[data-widget-key="windspeedmph"] input');
  input.focus();
  input.click();
  assert.equal(document.activeElement.dataset.widgetAction, 'visibility');
  list.querySelector('[data-widget-key="windspeedmph"] input').click();
  assert.equal(list.querySelector('[data-widget-key="windspeedmph"] input').checked, true);
  const activeDescriptor = Object.getOwnPropertyDescriptor(document, 'activeElement');
  Object.defineProperty(document, 'activeElement', { get: () => null, configurable: true });
  evaluate("widgetLayoutSignature = ''; renderVisualConditions()");
  if (activeDescriptor) Object.defineProperty(document, 'activeElement', activeDescriptor);
  else delete document.activeElement;
});

test('chart redraw and highlight fallbacks handle sparse series and older samples', async t => {
  const { document, window, evaluate } = openDashboard(t);
  await nextTurn();
  evaluate("const old = chartPlot; pulseChartReading(old, {...old, series: old.series.map(line => ({...line, points: []}))}); pulseChartReading({...old, series: []}, old)");
  evaluate("const same = chartPlot; pulseChartReading(same, same); pulseChartReading({...same,hours:1},same); pulseChartReading({...same,key:'other'},same)");
  evaluate("const nowPlot = chartPlot; pulseChartReading(nowPlot, {...nowPlot,series: nowPlot.series.map(line => ({...line,points:line.points.map(point=>({...point,time:point.time-100}))}))})");
  const reduced = openDashboard(t, { reducedMotion: true });
  await nextTurn();
  reduced.evaluate("highlightWeatherTile(document.querySelector('.weather-tile'), visualGroups[0])");
  const canvas = document.querySelector('#chart');
  evaluate('clearChartPointer(); chartSelection = null');
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
  evaluate('renderChart()');
  const position = evaluate('({x:chartPlot.x(chartPlot.points[0].time),y:chartPlot.top+10})');
  sendPointer(window, canvas, 'pointermove', { x: position.x, y: position.y });
  evaluate('renderChart()');
  evaluate('clearChartPointer(); showChartPoint(0); renderChart()');
  evaluate('historyWeather.history[0].metrics = {}; renderChart()');
  const original = document.activeElement;
  const title = document.querySelector('.widget-title');
  title.focus();
  const key = title.dataset.metric;
  evaluate('hiddenWidgetKeys.add(' + JSON.stringify(key) + '); renderVisualConditions()');
  assert(!document.querySelector('.widget-title[data-metric="' + key + '"]'));
  if (original) original.focus();
});

test('measurement fallbacks, stale readings and widget history retry paths remain usable', async t => {
  const { document, window, evaluate, setData } = openDashboard(t);
  await nextTurn();
  const select = document.querySelector('#sensor-names select');
  select.value = 'indoor';
  select.dispatchEvent(new window.Event('change'));
  assert.equal(document.querySelector('#sensor-names input').value, '');
  assert(evaluate("compareMeasurementOptions(new Option('Same','b'), new Option('Same','a'))") > 0);
  evaluate("renderMeasurementTile({key:'tempf',title:'Temperature',detail:['batt999'],color:'red'}, {tempf:50})");
  evaluate("weather.latest.metrics.batt999=1; renderMeasurementTile({key:'tempf',title:'Temperature',detail:['batt999'],color:'red'}, {tempf:50})");
  evaluate("drawTrace(document.createElement('canvas'), 'tempf', {history:[{time:1,metrics:{tempf:50}},{time:60,metrics:{tempf:55}}],until:60,hours:24,staleAfterSeconds:180,bucketSeconds:0})");
  evaluate("chartPlot={points:[{time:0,metrics:{}},{time:100,metrics:{}}], x:time=>time}");
  assert.equal(evaluate('nearestChartPoint(20)'), 0);
  const snapshot = fixture();
  snapshot.latest.received = stamp - 1000;
  setData(snapshot);
  await evaluate('refresh()');
  assert.match(document.querySelector('#status').textContent, /Stale reading/);
  evaluate('widgetWeather=undefined; pendingWidgets=new AbortController(); nextSummaryAt=Infinity');
  await evaluate('refresh()');
  assert(evaluate('pendingWidgets !== null'));
  evaluate('pendingWidgets=null');
});

test('refresh cleanup runs even if reporting an error fails', async t => {
  const { document, window, evaluate } = openDashboard(t);
  await nextTurn();
  window.fetch = async () => ({ ok: false });
  // Mock the drawing library boundary; actual canvas appearance is verified in Edge.
  window.RadialGauge = class {
    constructor(options) { this.options = options; }
    draw() { return this; }
    update(options) { Object.assign(this.options, options); return this; }
  };
  window.console.warn = () => { throw new Error('Logger failed'); };
  await assert.rejects(evaluate('refreshWidgetHistory()'), /Logger failed/);
  assert.equal(evaluate('pendingWidgets'), null);

  const summary = document.querySelector('#chart-summary');
  const summaryDescriptor = Object.getOwnPropertyDescriptor(window.Node.prototype, 'textContent');
  Object.defineProperty(summary, 'textContent', {
    set(value) {
      if (value.startsWith('Could not')) throw new Error('Summary unavailable');
      summaryDescriptor.set.call(this, value);
    },
    get() { return summaryDescriptor.get.call(this); }, configurable: true
  });
  evaluate('historyWeather=undefined');
  await assert.rejects(evaluate('refreshChart()'), /Summary unavailable/);
  assert.equal(evaluate('pendingHistory'), null);

  const status = document.querySelector('#status');
  Object.defineProperty(status, 'textContent', { set() { throw new Error('Status unavailable'); }, configurable: true });
  await assert.rejects(evaluate('refresh()'), /Status unavailable/);
  assert.equal(evaluate('pending'), null);
});

test('station model is shared, editable and protected from overlapping saves and refreshes', async t => {
  const snapshot = fixture();
  snapshot.stationModel = 'WS-5000';
  const { document, window, evaluate, setFailure, setData } = openDashboard(t, { snapshot });
  await nextTurn();
  const input = document.querySelector('#station-model');
  const form = document.querySelector('#station-model-form');
  const status = document.querySelector('#station-model-status');
  assert.equal(input.value, 'WS-5000');
  assert.equal(document.querySelector('#station-model-label').textContent, 'AMBIENT WEATHER WS-5000');
  input.value = 'WS-2000';
  evaluate("applyStationModel('WS-4000')");
  assert.equal(input.value, 'WS-2000');
  const originalFetch = window.fetch;
  let complete;
  window.fetch = (url, options) => url === '/api/settings'
    ? new Promise(resolve => { complete = async () => resolve(await originalFetch(url, options)); })
    : originalFetch(url, options);
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  assert(form.querySelector('button').disabled);
  evaluate("applyStationModel('WS-4000')");
  await complete();
  await nextTurn();
  assert.match(status.textContent, /saved/);
  assert.equal(input.value, 'WS-2000');
  assert.equal(snapshot.stationModel, 'WS-2000');
  assert.equal(document.querySelector('#station-model-label').textContent, 'AMBIENT WEATHER WS-2000');
  window.fetch = originalFetch;
  input.value = ' ';
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  await nextTurn();
  assert.equal(input.value, 'WS-2902');
  setFailure(url => url === '/api/settings');
  input.value = 'WS-5000';
  form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  await nextTurn();
  assert.match(status.textContent, /Could not save/);
  assert.equal(document.querySelector('#station-model-label').textContent, 'AMBIENT WEATHER WS-2902');
  assert(!form.querySelector('button').disabled);
  setFailure(false);
  input.value = 'WS-2902';
  setData({ ...snapshot, stationModel: 'WS-3000' });
  await evaluate('refresh()');
  assert.equal(input.value, 'WS-3000');
});
test('history data stays collapsed until requested, only enables database dates, and paginates daily readings', async t => {
  const { document, window, calls } = openDashboard(t);
  await new Promise(resolve => setTimeout(resolve, 5));
  const outer = document.querySelector('#history-data');
  assert(!outer.open);
  assert(!calls.some(call => call.url.includes('/api/weather/table')));
  outer.open = true;
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(document.querySelector('#data-start').textContent, /Nov 3, 2026/);
  const summary = document.querySelector('#data-tables table');
  assert.equal(summary.querySelectorAll('tbody tr').length, 3);
  assert.match(summary.textContent, /Average/);
  assert.equal(summary.querySelectorAll('thead th')[1].textContent, 'Outdoor temperature');
  assert(summary.querySelector('td small'));
  const raw = document.querySelector('.data-day-readings');
  raw.open = true;
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(raw.querySelectorAll('tbody tr').length, 100);
  assert.match(raw.querySelector('[role="status"]').textContent, /1–100 of 101/);
  const [previous, next] = raw.querySelectorAll('.data-pagination button');
  assert(previous.disabled);
  next.click();
  assert.equal(raw.querySelectorAll('tbody tr').length, 1);
  assert(next.disabled);
  previous.click();
  assert.equal(raw.querySelectorAll('tbody tr').length, 100);
  assert(raw.querySelector('td[title*="Estimated"]'));

  document.querySelector('#data-start').click();
  assert(!document.querySelector('#data-calendar').hidden);
  assert(document.querySelector('[data-vc-date="2026-11-02"] button').disabled);
  assert(!document.querySelector('[data-vc-date="2026-11-01"] button').disabled);
  document.querySelector('[data-vc-date="2026-11-02"] button').click();
  assert(!document.querySelector('#data-calendar').hidden);
  document.querySelector('[data-vc-date="2026-11-01"] button').click();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(document.querySelectorAll('.data-day').length, 2);
  assert(document.querySelector('#data-tables').textContent.includes('—'));

  document.querySelector('#data-end').click();
  document.querySelector('[data-vc-date="2026-11-01"] button').click();
  await new Promise(resolve => setTimeout(resolve, 5));
  document.querySelector('#data-start').click();
  document.querySelector('[data-vc-date="2026-11-03"] button').click();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(document.querySelector('#data-end').textContent, /Nov 3/);

  document.querySelector('#data-end').click();
  document.querySelector('#data-calendar [data-vc-arrow="prev"]').click();
  document.querySelector('[data-vc-date="2026-10-31"] button').click();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(document.querySelector('#data-start').textContent, /Oct 31/);
  document.querySelector('#data-start').click();
  document.querySelector('#data-calendar').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(document.activeElement.id, 'data-start');
  document.querySelector('#data-end').click();
  document.querySelector('#data-calendar').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  assert(!document.querySelector('#data-calendar').hidden);
  document.querySelector('#data-calendar').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(document.activeElement.id, 'data-end');
  outer.open = false;
  await new Promise(resolve => setTimeout(resolve, 5));
  assert(document.querySelector('#data-calendar').hidden);
});

test('history table handles no stored dates and failed date, summary, and daily requests', async t => {
  const empty = fixture();
  empty.grid = tableFixture();
  empty.grid.dates = [];
  const blank = openDashboard(t, { snapshot: empty });
  await new Promise(resolve => setTimeout(resolve, 5));
  blank.document.querySelector('#history-data').open = true;
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(blank.document.querySelector('#data-status').textContent, /No stored readings/);
  assert(blank.document.querySelector('#data-start').disabled);

  const { document, setFailure } = openDashboard(t);
  await new Promise(resolve => setTimeout(resolve, 5));
  setFailure(url => url === '/api/weather/dates');
  document.querySelector('#history-data').open = true;
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(document.querySelector('#data-status').textContent, /Could not load/);
  assert(!document.querySelector('#data-retry').hidden);
  setFailure(url => url.startsWith('/api/weather/table?'));
  document.querySelector('#data-retry').click();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(document.querySelector('#data-status').textContent, /Could not load/);
  setFailure(false);
  document.querySelector('#data-retry').click();
  await new Promise(resolve => setTimeout(resolve, 5));
  const day = document.querySelector('.data-day-readings');
  setFailure(url => url.includes('/table/day'));
  day.open = true;
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(day.textContent, /Could not load readings/);
  setFailure(false);
  day.open = false;
  await new Promise(resolve => setTimeout(resolve, 5));
  day.open = true;
  await new Promise(resolve => setTimeout(resolve, 5));
  assert(day.querySelector('table'));
});

test('history data ignores responses after closing and superseded date requests', async t => {
  const { document, window, evaluate } = openDashboard(t);
  await new Promise(resolve => setTimeout(resolve, 5));
  document.querySelector('#history-data').dispatchEvent(new window.Event('toggle'));
  const fetch = window.fetch;
  const pending = [];
  window.fetch = (url, options) => new Promise(resolve => pending.push(async () => resolve(await fetch(url, options))));
  const dates = evaluate('loadDataTable(true)');
  evaluate('dataRequest.abort()');
  await pending.shift()();
  await dates;
  window.fetch = fetch;
  await evaluate('loadDataTable(true)');

  window.fetch = (url, options) => new Promise(resolve => pending.push(async () => resolve(await fetch(url, options))));
  const report = evaluate('loadDataTable(false)');
  evaluate('dataRequest.abort()');
  await pending.shift()();
  await report;
  window.fetch = fetch;
  await evaluate('loadDataTable(true)');
  const target = document.createElement('div');
  window.testRowsTarget = target;
  window.testDayAbort = new window.AbortController();
  window.fetch = (url, options) => new Promise(resolve => pending.push(async () => resolve(await fetch(url, options))));
  const daily = evaluate("loadGridDay('2026-11-03', ['tempf'], testRowsTarget, testDayAbort.signal)");
  window.testDayAbort.abort();
  await pending.shift()();
  await daily;
  assert.equal(target.querySelector('table'), null);
  window.fetch = async () => { throw new window.DOMException('Cancelled', 'AbortError'); };
  await evaluate('loadDataTable(true)');
  await evaluate("loadGridDay('2026-11-03', ['tempf'], testRowsTarget, new AbortController().signal)");
});

test('individual reading lists handle an empty day and avoid duplicate loads while pending', async t => {
  const snapshot = fixture();
  snapshot.grid = tableFixture();
  snapshot.grid.rows['2026-11-03'] = [];
  const { document, window, evaluate, calls } = openDashboard(t, { snapshot });
  await new Promise(resolve => setTimeout(resolve, 5));
  document.querySelector('#history-data').open = true;
  await new Promise(resolve => setTimeout(resolve, 5));
  const details = document.querySelector('.data-day-readings');
  const fetch = window.fetch;
  let complete;
  window.fetch = (url, options) => new Promise(resolve => {
    complete = async () => resolve(await fetch(url, options));
  });
  details.open = true;
  await new Promise(resolve => setTimeout(resolve, 5));
  details.dispatchEvent(new window.Event('toggle'));
  await complete();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.match(details.textContent, /No readings/);
  assert.equal(calls.filter(call => call.url.includes('/table/day')).length, 1);
  details.open = false;
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(evaluate("gridColumnLabel('mystery')"), 'mystery');
  const extraKeys = evaluate("gridColumns({summary:{count:1,metrics:{temp5f:{},batt5:{},mystery:{}}},days:[]})");
  assert.equal(extraKeys.length, 3);
});
test('automatic refresh can pause and resume while manual refresh remains available', async t => {
  const { document, window, calls, poll, evaluate, setData } = openDashboard(t);
  await nextTurn();
  const toggle = document.querySelector('#toggle-auto-refresh');
  const before = calls.length;
  toggle.click();
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(toggle.querySelector('[data-auto-refresh-label]').textContent, 'Resume');
  assert(toggle.querySelector('[data-auto-refresh-label]').classList.contains('visually-hidden'));
  assert.match(toggle.querySelector('[data-auto-refresh-icon]').style.getPropertyValue('--refresh-icon'), /play-fill.svg/);
  assert.match(toggle.getAttribute('aria-label'), /Resume/);
  assert.match(document.querySelector('#auto-refresh-status').textContent, /paused/);
  poll();
  await nextTurn();
  assert.equal(calls.length, before);
  const updated = fixture();
  updated.latest.metrics.tempf = 63;
  setData(updated);
  document.querySelector('#refresh-weather').click();
  await nextTurn();
  assert(calls.length > before);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  const afterManual = calls.length;
  poll();
  await nextTurn();
  assert.equal(calls.length, afterManual);
  toggle.click();
  await nextTurn();
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(toggle.querySelector('[data-auto-refresh-label]').textContent, 'Pause');
  assert.match(toggle.querySelector('[data-auto-refresh-icon]').style.getPropertyValue('--refresh-icon'), /pause-fill.svg/);
  assert.match(document.querySelector('#auto-refresh-status').textContent, /resumed/);
  assert(calls.length > afterManual);
  const afterResume = calls.length;
  poll();
  await nextTurn();
  assert(calls.length > afterResume);
  evaluate('pending = new AbortController()');
  const beforePending = calls.length;
  poll();
  await nextTurn();
  assert.equal(calls.length, beforePending);
  evaluate('pending = null');
});

test('Compact view keeps widget groups and readings while removing all instruments and battery fields', async t => {
  const snapshot = fixture();
  snapshot.latest.metrics.battin = 1;
  snapshot.latest.metrics.temp2f = 65;
  snapshot.latest.metrics.batt2 = 1;
  const { document, window, evaluate, calls } = openDashboard(t, { snapshot });
  await nextTurn();
  document.querySelector('[data-weather-view="compact"]').click();
  const panel = document.querySelector('#visual-conditions');
  assert.equal(panel.dataset.weatherView, 'compact');
  assert(panel.querySelector('[data-condition-group="outdoor"]'));
  assert(panel.querySelector('.indoor-group'));
  assert.equal(panel.querySelector('canvas, .wind-compass, .rain-columns, .instrument-scale'), null);
  assert(!panel.textContent.includes('battery'));
  assert.match(panel.textContent, /humidity/i);
  assert(panel.textContent.includes('Rain this hour'));
  assert(panel.textContent.includes('Event rain'));
  const temperature = document.querySelector('#tempf');
  assert.equal(temperature.textContent, '62.5°F');
  const wind = panel.querySelector('[data-metric="windspeedmph"]');
  wind.click();
  await nextTurn();
  assert.equal(document.querySelector('#metric').value, 'windspeedmph');

  const layout = document.querySelector('#widget-layout-list');
  layout.querySelector('[data-widget-key="windspeedmph"] input').click();
  assert.equal(panel.querySelector('[data-metric="windspeedmph"]'), null);
  const saved = window.localStorage.getItem('stationview-widget-layout');
  const reloaded = openDashboard(t, { snapshot, storage: { 'weather-view': 'compact', 'stationview-widget-layout': saved } });
  await nextTurn();
  assert.equal(reloaded.document.querySelector('#visual-conditions').dataset.weatherView, 'compact');
  assert.equal(reloaded.document.querySelector('.wind-compass'), null);
  const before = calls.length;
  await evaluate('refresh(true)');
  assert(!calls.slice(before).filter(call => call.url.includes('/history')).some(call => new URL(call.url, 'http://stationview.test').searchParams.get('metrics') === 'tempf,tempinf,temp1f,temp2f'));
  document.querySelector('[data-weather-view="graphical"]').click();
  await nextTurn();
  assert(panel.querySelector('.rain-columns'));
  assert(panel.querySelector('canvas'));
});
test('StationView migrates existing widget layouts and reset clears both storage versions', async t => {
  const legacy = JSON.stringify({ order: ['windspeedmph','tempf'], hidden: ['uv'], outdoorColumns: 2 });
  const { document, window } = openDashboard(t, { storage: { 'weatherpi-widget-layout': legacy } });
  await nextTurn();
  assert.equal(window.localStorage.getItem('stationview-widget-layout'), legacy);
  assert.equal(document.querySelector('#widget-layout-list [data-widget-key]').dataset.widgetKey, 'windspeedmph');
  assert.equal(document.querySelector('#outdoor-grid-columns').value, '2');
  document.querySelector('#reset-widgets').click();
  assert.equal(window.localStorage.getItem('weatherpi-widget-layout'), null);
  assert.equal(window.localStorage.getItem('stationview-widget-layout'), null);
  const current = JSON.stringify({ order: ['tempf'], hidden: [] });
  const preferred = openDashboard(t, { storage: { 'stationview-widget-layout': current, 'weatherpi-widget-layout': legacy } });
  await nextTurn();
  assert.equal(preferred.document.querySelector('#widget-layout-list [data-widget-key]').dataset.widgetKey, 'tempf');
});

test('condition logo follows readings, handles missing and stale data, and refreshes with uploads', async t => {
  const app = openDashboard(t);
  await nextTurn();
  const logo = app.document.querySelector('#condition-logo');
  assert.match(logo.src, /rain-day.svg$/);
  async function check(metrics, state, latestOverrides = {}) {
    const data = fixture();
    data.latest = { ...data.latest, ...latestOverrides, metrics };
    app.setData(data);
    await app.evaluate('refresh()');
    assert.match(logo.src, new RegExp('/' + state + '.svg$'));
    assert.match(logo.title, /not a forecast/);
  }
  await check({ lightning_time: stamp, rainratein: 1 }, 'lightning');
  await check({ lightning_time: 0 }, 'unknown');
  await check({ lightning_time: stamp + 60 }, 'unknown');
  await check({ lightning_time: stamp - 1800 }, 'unknown');
  await check({ lightning_time: stamp - 1770 }, 'lightning');
  await check({ windspeedmph: 20 }, 'wind');
  await check({ windgustmph: 22 }, 'wind');
  await check({ solarradiation: 400, rainratein: 0 }, 'sun');
  await check({ solarradiation: 100 }, 'mixed');
  await check({ solarradiation: 0 }, 'cloud');
  await check({}, 'unknown');
  await check({ solarradiation: 500 }, 'unknown', { time: stamp - 200 });
  const empty = fixture();
  empty.latest = null;
  app.setData(empty);
  await app.evaluate('refresh()');
  assert.match(logo.src, /unknown.svg$/);
});

test('day/night logos follow calculated solar position and keep sensor-only fallbacks', async t => {
  const app = openDashboard(t);
  await nextTurn();
  const logo = app.document.querySelector('#condition-logo');
  async function check(isDaytime, metrics, expected, latestOverrides = {}) {
    const data = fixture();
    data.isDaytime = isDaytime;
    data.latest = { ...data.latest, ...latestOverrides, metrics };
    app.setData(data);
    await app.evaluate('refresh()');
    assert.equal(logo.getAttribute('src'), 'conditions/' + expected + '.svg');
  }
  await check(false, { solarradiation: 0 }, 'night');
  await check(false, { solarradiation: 450 }, 'night');
  await check(true, { solarradiation: 0 }, 'cloud');
  await check(undefined, { solarradiation: 0 }, 'cloud');
  await check(null, { solarradiation: 0 }, 'cloud');
  await check(undefined, { solarradiation: -1 }, 'unknown');
  await check(undefined, { solarradiation: 6 }, 'cloud');
  await check(false, {}, 'unknown');
  await check(false, { solarradiation: 0 }, 'unknown', { time: stamp - 200 });
  for (const [key, value, state] of [['rainratein', 1, 'rain'], ['windspeedmph', 22, 'wind'], ['lightning_time', stamp, 'lightning']]) {
    await check(false, { [key]: value }, state + '-night');
    assert.match(logo.title, /nighttime/);
    await check(true, { solarradiation: 0, [key]: value }, state + '-day');
    await check(undefined, { solarradiation: 100, [key]: value }, state + '-day');
    await check(undefined, { [key]: value }, state);
  }
});

test('location settings save, clear, preserve unfinished edits, and handle validation, races and failure', async t => {
  const app = openDashboard(t);
  await nextTurn();
  const { document, window } = app;
  const lat = document.querySelector('#station-latitude');
  const lon = document.querySelector('#station-longitude');
  const form = document.querySelector('#station-location-form');
  const status = document.querySelector('#station-location-status');
  const submit = () => form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  lat.value = '34';
  submit();
  assert.match(status.textContent, /both/);
  lon.value = '-118';
  lat.value = '100';
  submit();
  assert.equal(document.querySelector('#station-location-form button[type=submit]').disabled, false);
  lat.value = '34';
  submit();
  submit();
  await nextTurn();
  assert.match(status.textContent, /saved/);
  assert.deepEqual(JSON.parse(app.calls.find(c => c.url === '/api/settings/location').options.body), {latitude:34, longitude:-118});
  lat.value = '35';
  app.evaluate('applyStationLocation({latitude:36,longitude:-119})');
  assert.equal(lat.value, '35');
  lat.value = '36';
  lon.value = '-119';
  app.evaluate('applyStationLocation({latitude:37,longitude:-120})');
  assert.equal(lat.value, '37');
  assert.equal(lon.value, '-120');
  lat.value = '';
  lon.value = '';
  submit();
  await nextTurn();
  assert.match(status.textContent, /cleared/);
  app.setFailure(url => url === '/api/settings/location');
  lat.value = '0';
  lon.value = '0';
  submit();
  await nextTurn();
  assert.match(status.textContent, /Could not save/);
  assert.equal(document.querySelector('#station-location-form button[type=submit]').disabled, false);
});

test('browser geolocation fills coordinates only on request and handles unavailable services and permission errors', async t => {
  const app = openDashboard(t);
  await nextTurn();
  const { document, window } = app;
  const button = document.querySelector('#use-browser-location');
  const status = document.querySelector('#station-location-status');
  const lat = document.querySelector('#station-latitude');
  const lon = document.querySelector('#station-longitude');
  const priorCalls = app.calls.length;
  button.click();
  assert.match(status.textContent, /HTTPS or localhost/);
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  button.click();
  assert.match(status.textContent, /HTTPS or localhost/);
  let success, failure, options;
  Object.defineProperty(window.navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition(ok, fail, settings) { success=ok; failure=fail; options=settings; }
  }});
  button.click();
  assert.equal(button.disabled, true);
  button.dispatchEvent(new window.Event('click'));
  assert.equal(options.timeout, 10000);
  success({ coords: { latitude: 34.12345, longitude: -118.54321 } });
  assert.equal(lat.value, '34.12345');
  assert.equal(lon.value, '-118.54321');
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /Verify/);
  assert.equal(app.calls.length, priorCalls);
  for (const [code, message] of [[1,/permission denied/],[2,/unavailable/],[3,/timed out/],[99,/Could not get/]]) {
    button.click();
    failure({code});
    assert.match(status.textContent,message);
    assert.equal(button.disabled,false);
    assert.equal(lat.value,'34.12345');
  }
  window.navigator.geolocation.getCurrentPosition = () => { throw new Error('Policy blocked'); };
  button.click();
  assert.match(status.textContent,/Could not access/);
  assert.equal(button.disabled,false);
});

test('header controls remain directly available without a details toggle', async t => {
  const { document } = openDashboard(t);
  await nextTurn();
  assert.equal(document.querySelector('#toggle-header'), null);
  assert.ok(document.querySelector('#header-controls #refresh-weather'));
  assert.ok(document.querySelector('#header-controls #toggle-auto-refresh'));
  assert.ok(document.querySelector('#header-controls #open-configuration'));
});

test('header moon phase covers all eight stages, illumination, and dates before the reference', async t => {
  const app = openDashboard(t);
  await nextTurn();
  const indicator = app.document.querySelector('#moon-phase');
  const reference = Date.UTC(2000, 0, 6, 18, 14) / 1000;
  const period = 29.530588853 * 86400;
  const names = ['New moon','Waxing crescent','First quarter','Waxing gibbous','Full moon','Waning gibbous','Last quarter','Waning crescent'];
  const paths = new Set();
  for (let index = 0; index < 8; index++) {
    app.evaluate('updateMoonPhase(' + (reference + period * index / 8) + ')');
    assert.ok(indicator.title.startsWith(names[index]));
    assert.equal(indicator.getAttribute('aria-label'),indicator.title);
    paths.add(app.document.querySelector('#moon-illuminated').getAttribute('d'));
  }
  assert.equal(paths.size,8);
  app.evaluate('updateMoonPhase(' + (reference + period / 2) + ')');
  assert.match(indicator.title,/100% illuminated/);
  app.evaluate('updateMoonPhase(' + (reference - period / 4) + ')');
  assert.match(indicator.title,/Last quarter/);
  app.evaluate('updateMoonPhase(' + (reference + period * .99) + ')');
  assert.match(indicator.title,/New moon/);
  assert.equal(indicator.tabIndex,0);
});

test('view controls live inside draggable configuration rather than the header', async t => {
  const { document } = openDashboard(t);
  await nextTurn();
  assert.equal(document.querySelector('#header-controls .view-switch'), null);
  assert.equal(document.querySelectorAll('#configuration [data-weather-view]').length, 2);
  assert.match(document.querySelector('.configuration-heading').title, /Drag/);
  document.querySelector('#configuration [data-weather-view="compact"]').click();
  assert.equal(document.querySelector('#configuration [data-weather-view="compact"]').getAttribute('aria-pressed'), 'true');
  document.querySelector('#configuration [data-weather-view="graphical"]').click();
  assert.equal(document.querySelector('#configuration [data-weather-view="graphical"]').getAttribute('aria-pressed'), 'true');
  document.querySelector('#open-configuration').click();
  const invalid = document.querySelector('#configuration [data-weather-view="graphical"]');
  invalid.dataset.weatherView = 'invalid';
  invalid.click();
  assert.equal(document.querySelector('#visual-conditions').hidden, false);
});

test('Bootstrap 6 is local and unavailable or empty dates cannot change the history range', async t => {
  const { document, window, calls, evaluate } = openDashboard(t);
  await nextTurn();
  assert.equal(evaluate('bootstrap.Dialog.VERSION'), '6.0.0-alpha.1');
  assert(document.querySelector('link[href^="vendor/bootstrap/"]'));
  assert(document.querySelector('script[src^="vendor/bootstrap/"]'));
  assert.equal(document.querySelector('script[src*="cdn."]'), null);
  const outer = document.querySelector('#history-data');
  outer.open = true;
  await new Promise(resolve => setTimeout(resolve, 5));
  document.querySelector('#data-start').click();
  const before = calls.length;
  evaluate("selectDataDate(undefined); selectDataDate('2026-11-02')");
  assert.equal(calls.length, before);
  assert.match(document.querySelector('#data-start').textContent, /Nov 3/);
  assert(document.querySelector('#data-calendar [data-vc-date="2026-11-02"] button').disabled);
  assert.equal(document.querySelectorAll('#data-calendar [data-vc="column"]').length, 2);
  assert.equal(document.querySelector('#data-calendar-days').contains(document.activeElement), true);
  document.querySelector('#data-calendar').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(document.activeElement.id, 'data-start');
});

test('data-table visibility defaults off, restores opt-in and cancels hidden work', async t => {
  const app = openDashboard(t);
  await nextTurn();
  const { document, window, calls, evaluate } = app;
  const section = document.querySelector('#history-data');
  const toggle = document.querySelector('#show-history-data');
  assert.equal(section.hidden,true);
  assert.equal(toggle.checked,false);
  assert.equal(calls.some(c=>c.url.includes('/api/weather/table')),false);
  toggle.checked=true;
  toggle.dispatchEvent(new window.Event('change'));
  assert.equal(section.hidden,false);
  assert.equal(section.open,false);
  assert.equal(window.localStorage.getItem('stationview-show-data-table'),'true');
  section.open=true;
  await new Promise(resolve=>setTimeout(resolve,5));
  toggle.checked=false;
  toggle.dispatchEvent(new window.Event('change'));
  assert.equal(section.hidden,true);
  assert.equal(section.open,false);
  assert.equal(evaluate('dataRequest.signal.aborted'),true);
  assert.equal(window.localStorage.getItem('stationview-show-data-table'),'false');
  const restored=openDashboard(t,{storage:{'stationview-show-data-table':'true'}});
  await nextTurn();
  assert.equal(restored.document.querySelector('#history-data').hidden,false);
  assert.equal(restored.document.querySelector('#show-history-data').checked,true);
  const invalid=openDashboard(t,{storage:{'stationview-show-data-table':'invalid'}});
  await nextTurn();
  assert.equal(invalid.document.querySelector('#history-data').hidden,true);
  const blocked=openDashboard(t,{blockedStorage:true});
  await nextTurn();
  const blockedToggle=blocked.document.querySelector('#show-history-data');
  blockedToggle.checked=true;
  blockedToggle.dispatchEvent(new blocked.window.Event('change'));
  assert.equal(blocked.document.querySelector('#history-data').hidden,false);
});

test('header archive totals show real stored counts and update on refresh', async t => {
  const data = fixture();
  data.archiveStatistics = { days: 542, entries: 156105 };
  const app = openDashboard(t, { snapshot: data });
  await nextTurn();
  assert.equal(app.document.querySelector('#archive-statistics').textContent,
    'Days recorded: 542 · Database entries: 156,105');
  data.archiveStatistics = { days: 543, entries: 156106 };
  app.setData(data);
  await app.evaluate('refreshSummary()');
  assert.equal(app.document.querySelector('#archive-statistics').textContent,
    'Days recorded: 543 · Database entries: 156,106');
  data.archiveStatistics = { days: 0, entries: 0 };
  await app.evaluate('refreshSummary()');
  assert.equal(app.document.querySelector('#archive-statistics').textContent,
    'Days recorded: 0 · Database entries: 0');
});
test('showcase keeps outdoor and room trends, condition text, units and pressure gauge', async t => {
  const app = openDashboard(t);
  await nextTurn();
  const hero = app.document.querySelector('.outdoor-hero');
  assert(hero.querySelector('.tile-trace'));
  assert.equal(hero.querySelector('.reading-unit').textContent, '°F');
  assert.match(hero.querySelector('.hero-high-low').textContent, /Low 56°FHigh 64°F/);
  assert.equal(hero.querySelector('.hero-condition-label').textContent,
    app.document.querySelector('#condition-logo').alt);
  assert(app.document.querySelector('.pressure-dial .pressure-gauge'));
  assert.equal(app.document.querySelectorAll('.indoor-grid .tile-trace').length, 2);
  app.evaluate("makeInstrument({key:'baromrelin',graphic:'pressure',color:'purple'}, {})");
  hero.querySelector('.widget-title').click();
  await nextTurn();
  assert.equal(app.document.querySelector('#metric').value, 'tempf');
});
test('showcase header retains identity, seconds, station details and independent wall clock', async t => {
  const app = openDashboard(t);
  await nextTurn();
  assert(app.document.querySelector('.dashboard-header .site-brand #condition-logo'));
  assert(app.document.querySelector('.dashboard-header .site-brand #moon-phase'));
  assert(app.document.querySelector('.header-station #archive-statistics'));
  assert.equal(app.document.querySelector('#status').dataset.state, 'connected');
  app.document.querySelector('#toggle-auto-refresh').click();
  app.evaluate("updateHeaderClock(new Date('2026-11-20T08:12:34Z'))");
  assert.equal(app.document.querySelector('#header-clock-time').dateTime, '2026-11-20T08:12:34.000Z');
  assert.match(app.document.querySelector('#header-clock-time').textContent, /:34/);
  assert(app.document.querySelector('#header-clock-date').textContent.includes('2026'));
  assert.equal(app.document.querySelectorAll('#header-controls button').length, 3);
});
test('Canvas Gauges reuses its dial, updates readings, and respects missing data and reduced motion', async t => {
  const app = openDashboard(t, { reducedMotion: true });
  await nextTurn();
  const canvas = app.document.querySelector('.pressure-gauge');
  assert.equal(app.evaluate('pressureDial.gauge.options.value'), 29.781);
  assert.equal(app.evaluate('pressureDial.gauge.options.animation'), false);
  assert.match(canvas.getAttribute('aria-label'), /29.8/);
  app.evaluate('makePressureGauge(30.123456)');
  assert.equal(app.evaluate('pressureDial.gauge.options.value'), 30.123456);
  assert.equal(app.evaluate('pressureDial.canvas'), canvas);
  app.evaluate('makePressureGauge(undefined)');
  assert.equal(app.evaluate('pressureDial.gauge.options.needle'), false);
  app.evaluate('makePressureGauge(29.8)');
  assert.equal(app.evaluate('pressureDial.gauge.options.needle'), true);
});
test('wind radial gauge uses cardinal points and wraps directions without losing its instance', async t => {
  const app = openDashboard(t);
  await nextTurn();
  const canvas = app.document.querySelector('.wind-direction-gauge');
  assert(canvas);
  assert.match(canvas.getAttribute('aria-label'), /250/);
  assert.equal(app.evaluate('windDial.gauge.options.useMinPath'), true);
  assert.equal(app.evaluate('windDial.gauge.options.majorTicks.join(",")'), 'N,NE,E,SE,S,SW,W,NW,N');
  app.evaluate('makeWindGauge(360)');
  assert.equal(app.evaluate('windDial.gauge.options.value'), 0);
  app.evaluate('makeWindGauge(-45)');
  assert.equal(app.evaluate('windDial.gauge.options.value'), 315);
  app.evaluate('makeWindGauge(359.75)');
  assert.equal(app.evaluate('windDial.gauge.options.value'), 359.75);
  assert.equal(app.evaluate('windDial.canvas'), canvas);
  app.evaluate('makeWindGauge(undefined)');
  assert.equal(app.evaluate('windDial.gauge.options.needle'), false);
  app.evaluate('makeWindGauge(0)');
  assert.equal(app.evaluate('windDial.gauge.options.needle'), true);
});