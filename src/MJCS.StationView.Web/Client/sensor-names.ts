/** @file Shared sensor naming, label substitution, and rename form behavior. */

const sensorForm = requiredElement<HTMLFormElement>('#sensor-names');
const sensorSelect = requiredElement<HTMLSelectElement>('select[name="sensor"]', sensorForm);
const nameInput = requiredElement<HTMLInputElement>('input[name="label"]', sensorForm);
const nameStatus = requiredElement<HTMLElement>('#sensor-name-status');
let sensorNames: Record<string, string> = {};
let savingName = false;

/**
 * Map supported temperature, humidity, and battery metric families to a shared sensor identifier.
 * @returns The indoor, outdoor, or numbered channel identifier, or undefined for unrelated metrics.
 */
function sensorForMetric(key: string): string | undefined {
  const numbered = /^(?:temp|humidity|batt|dewpt|heatindex)([0-9]{1,10})(?:f)?$/.exec(key);
  if (numbered) return 'channel-' + numbered[1];
  if (['tempinf', 'humidityin', 'dewptinf', 'feelslikein', 'battin'].includes(key)) return 'indoor';
  if (['tempf', 'humidity', 'dewptf', 'feelslike', 'windchillf', 'battout'].includes(key)) return 'outdoor';
  return undefined;
}

/** Apply a custom sensor name while retaining the measurement portion of the default label. */
function displayedMetricLabel(key: string, label: string) {
  const sensor = sensorForMetric(key);
  if (!sensor) return label;
  const custom = sensorNames[sensor];
  if (!custom) return label;

  // Replace the standard sensor prefix once so custom names stay on the same line as the measurement.
  const prefix = sensor === 'indoor' ? 'Indoor' : sensor === 'outdoor' ? 'Outdoor' : 'Sensor ' + sensor.slice(8);
  if (label === prefix) return custom;
  if (label.startsWith(prefix + ' ')) return custom + label.slice(prefix.length);
  return custom + ' · ' + label;
}

/** Refresh chart option labels and register newly discovered numbered sensors in configuration. */
function updateSensorNameLabels() {
  let labelsChanged = false;
  for (const [key, label] of metrics) {
    const option = metric.options.namedItem('metric-' + key);
    if (option) {
      const optionLabel = historyOptionLabel(key, label);
      if (option.text !== optionLabel) {
        option.text = optionLabel;
        labelsChanged = true;
      }
    }
const sensor = sensorForMetric(key);
    if (sensor?.startsWith('channel-') && !sensorSelect.options.namedItem(sensor)) {
      const option = new Option('Sensor ' + sensor.slice(8), sensor);
      option.id = sensor;
      sensorSelect.add(option);
    }
  }
  if (labelsChanged) sortMeasurementOptions();
}

/** Apply shared names from polling while preserving an unfinished or currently saving name edit. */
function applySensorNames(names: Record<string, string>) {
  const previousName = sensorNames[sensorSelect.value] ?? '';
  sensorNames = names;
  updateSensorNameLabels();
  // A poll may replace untouched text, but must leave a user's draft alone.
  if (!savingName && nameInput.value === previousName)
    nameInput.value = sensorNames[sensorSelect.value] ?? '';
}

/** Initialize sensor selection and persist renames, then refresh all dependent dashboard views. */
function setupSensorNames() {
  sensorSelect.add(new Option('Outdoor sensor', 'outdoor'));
  sensorSelect.add(new Option('Indoor sensor', 'indoor'));
  sensorSelect.addEventListener('change', () => {
    nameInput.value = sensorNames[sensorSelect.value] ?? '';
    nameStatus.textContent = '';
  });
  sensorForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (savingName) return;
    const sensor = sensorSelect.value;
    const name = nameInput.value.trim();
    savingName = true;
    const button = requiredElement<HTMLButtonElement>('button', sensorForm);
    button.disabled = true;
    try {
      const response = await fetch('/api/sensor-names/' + encodeURIComponent(sensor), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      if (!response.ok) throw new Error('Save failed');
      if (name) sensorNames[sensor] = name;
      else delete sensorNames[sensor];
      updateSensorNameLabels();
      renderVisualConditions();
      renderQuickView();
      renderChart();
      nameStatus.textContent = name ? 'Sensor name saved.' : 'Default sensor name restored.';
      refresh();
    } catch {
      nameStatus.textContent = 'Could not save the sensor name. Try again.';
    } finally {
      savingName = false;
      button.disabled = false;
    }
  });
}
