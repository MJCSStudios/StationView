/**
 * Focused regression tests for dashboard logic using isolated VM contexts.
 * Loads selected sections of the generated bundle so each test can supply only
 * the DOM, storage, and network dependencies needed by the behavior under test.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const dashboard = readFileSync(new URL('../../../src/MJCS.StationView.Web/wwwroot/weather-dashboard.js', import.meta.url), 'utf8');

/**
 * Evaluates the source between two exclusive boundary markers in a prepared VM.
 * The start marker is included; the end marker is excluded. Missing or reordered
 * markers fail immediately rather than silently running an empty test fixture.
 * @param {string} source Generated dashboard JavaScript.
 * @param {string} start Text marking the beginning of the section to execute.
 * @param {string} end Text marking the following section.
 * @param {import("node:vm").Context} context Isolated globals supplied by the test.
 */
function loadBetween(source, start, end, context) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert(first >= 0 && last > first);
  vm.runInContext(source.slice(first, last), context);
}

test('widget settings restore and request a range independently of chart history', async () => {
  const stored = new Map([['widget-range', '72']]);
  const requested = [];
  const selector = { value: '24', options: [{ value: '24' }, { value: '72' }],
    addEventListener(_, listener) { this.change = listener; } };
  const context = vm.createContext({
    requiredElement: () => selector, AbortController, console,
    localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
    renderVisualConditions() {},
    orderWeatherTiles: groups => groups, hiddenWidgetKeys: new Set(),
    activeView: 'graphical', visualGroups: [{ key: 'tempf', detail: [] }], metrics: [['temp1f']],
    async fetchWeatherHistory(hours, keys) { requested.push([hours, Array.from(keys)]); return { hours }; }
  });
  loadBetween(dashboard, 'const widgetRange', 'function drawTrace', context);
  vm.runInContext('setupWidgetRange()', context);
  assert.equal(selector.value, '72');
  await vm.runInContext('refreshWidgetHistory()', context);
  assert.deepEqual(requested, [[72, ['tempf', 'temp1f']]]);
  assert.equal(vm.runInContext('widgetWeather.hours', context), 72);
  selector.value = '24';
  selector.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stored.get('widget-range'), '24');
  assert.equal(vm.runInContext('widgetWeather.hours', context), 24);
});

test('widget rainfall uses database totals instead of the latest raw counters', () => {
  const context = vm.createContext({
    weather: { latest: { metrics: { weeklyrainin: 42, monthlyrainin: 42, yearlyrainin: 42, dailyrainin: 2 } },
      rainfallTotals: { week: 3, month: 4, year: 5 } }
  });
  loadBetween(dashboard, 'function currentWeatherMetric', 'function renderVisualConditions', context);
  const totals = vm.runInContext("['weeklyrainin','monthlyrainin','yearlyrainin','dailyrainin'].map(key => currentWeatherMetric(key))", context);
  assert.deepEqual(Array.from(totals), [3, 4, 5, 2]);
});

test('manual refresh acknowledges success even with unchanged measurements', async () => {
  const classes = new Set();
  const attributes = new Map();
  let clearFeedback;
  let click;
  let reresolve;
  let successes = true;
  let requests = 0;
  const button = {
    getAttribute: key => attributes.get(key),
    setAttribute: (key, value) => attributes.set(key, value),
    removeAttribute: key => attributes.delete(key),
    addEventListener: (_, listener) => { click = listener; }
  };
  const main = { getBoundingClientRect() {},
    classList: { remove: key => classes.delete(key), add: key => classes.add(key) } };
  const context = vm.createContext({
    requiredElement: selector => selector === 'main' ? main : button,
    clearTimeout() {}, setTimeout: callback => { clearFeedback = callback; },
    refresh() { requests++; return new Promise(resolve => { reresolve = () => resolve(successes); }); }
  });
  loadBetween(dashboard, 'const dashboard =', "range.addEventListener('change'", context);
  const fetching = click();
  assert.equal(attributes.get('aria-busy'), 'true');
  await click();
  assert.equal(requests, 1);
  reresolve();
  await fetching;
  assert(classes.has('refresh-feedback'));
  assert(!attributes.has('aria-busy'));
  clearFeedback();
  assert(!classes.has('refresh-feedback'));
  successes = false;
  const failed = click();
  reresolve();
  await failed;
  assert(!classes.has('refresh-feedback'));
});

test('history groups, nearest point selection, and displayed precision match the dashboard', () => {
  const context = vm.createContext({
    requiredElement() {}, chartTooltip: {},
    chartPlot: { points: [{ time: 10 }, { time: 20 }, { time: 90 }], x: time => time }
  });
  loadBetween(dashboard, 'const historyGroups', 'function showChartPoint', context);
  assert.equal(vm.runInContext('historyGroups.map(group => group.keys.length).join()', context), '3,3,3,2,2,2');
  assert.equal(vm.runInContext('nearestChartPoint(24)', context), 1);
  assert.equal(vm.runInContext('nearestChartPoint(86)', context), 2);
  const declaration = dashboard.match(/^const number = .*;$/m)?.[0];
  assert(declaration);
  const formatted = vm.runInNewContext(declaration + '\nnumber.format(29.781) + " inHg"', {
    Intl: { NumberFormat: function (_, options) { return new Intl.NumberFormat('en-US', options); } }
  });
  assert.equal(formatted, '29.8 inHg');
});

test('Quick View includes named sensors, period extremes, and the estimated rate label', () => {
  function element(_, __, textContent = '') {
    return { textContent, children: [], setAttribute() {}, append(...children) { this.children.push(...children); },
      replaceChildren(fragment) { this.children = fragment.children; }, get childElementCount() { return this.children.length; } };
  }
  const container = element();
  const weather = { latest: { metrics: { temp1f: 70, rainratein: .2 }, rainRateEstimated: true },
    temperatureRanges: { temp1f: { year: { high: 80, low: 65, highDate: "2026-11-10", lowDate: "2026-11-01" } } } };
  const context = vm.createContext({
    document: { createDocumentFragment: element }, requiredElement: () => container,
    weather, element, isFiniteNumber: Number.isFinite,
    sensorNames: { 'channel-1': 'Bedroom' }, number: new Intl.NumberFormat('en-US'),
    currentWeatherMetric: key => weather.latest.metrics[key]
  });
  loadBetween(dashboard, 'const quickView', 'const configurationDialog', context);
  vm.runInContext('renderQuickView();', context);
  const rain = container.children.find(group => group.children[0].textContent === 'Rainfall');
  const bedroom = container.children.find(group => group.children[0].textContent === 'Bedroom');
  assert(rain.children[1].children.some(row => row.children[0].textContent === 'Rate (1-hour avg.)'));
  assert(bedroom.children[1].children.some(row => row.children[1].textContent === '80°F / 65°F' && row.title.includes('2026')));
});

test('widget trends average time buckets and preserve reporting gaps', () => {
  const context = vm.createContext({});
  loadBetween(dashboard, 'function widgetTrendPoints', 'function drawTrace', context);
  const result = vm.runInContext("widgetTrendPoints([{time:0,value:10},{time:20,value:14},{time:60,value:20},{time:600,value:30}],0,3600,120)", context);
  assert.equal(result.length, 3);
  assert.equal(result[0].value, 12);
  assert.equal(result[0].time, 10);
  assert.equal(result[1].breakBefore, false);
  assert.equal(result[2].breakBefore, true);
});

test('five-minute imported readings remain connected across a 24-hour widget trend', () => {
  const context = vm.createContext({});
  loadBetween(dashboard, 'function widgetTrendPoints', 'function drawTrace', context);
  const result = vm.runInContext("widgetTrendPoints(Array.from({length:288},(_,i)=>({time:i*300,value:60+i/100})),0,86400,1440)", context);
  assert.equal(result.length, 60);
  assert.equal(result.filter(point => point.breakBefore).length, 1);
  assert(result.at(-1).time - result[0].time > 23 * 3600);
});
