/** @file Measured-condition icons shared by the header and outdoor overview. */

// The logo describes measured conditions, not a forecast or an inferred cloud-cover percentage.
/**
 * Update the header and outdoor overview from fresh measured conditions.
 * Lightning, rain, and wind take priority over sunlight; missing or stale data stays neutral.
 * @param data - Current readings and server-provided daylight and freshness information.
 */
function updateConditionLogo(data: CurrentWeather): void {
  const logo = requiredElement<HTMLImageElement>('#condition-logo');
  const latest = data.latest;
  let state = 'unknown';
  let description = 'Waiting for current weather readings';
  if (latest) {
    const metrics = latest.metrics;
    const solar = metrics.solarradiation;
    // Saved coordinates determine daylight astronomically, even on an overcast day.
    // Without a location, sunlight supports a day icon but darkness stays ambiguous.
    const phase = data.isDaytime === undefined || data.isDaytime === null
      ? Number.isFinite(solar) && solar! > 5 ? 'day' : 'unknown'
      : data.isDaytime ? 'day' : 'night';
    if (data.until - Math.min(latest.time, latest.received) > data.staleAfterSeconds) {
      description = 'Weather readings are stale';
    } else if (Number.isFinite(metrics.lightning_time) && metrics.lightning_time! > 0
      && data.until >= metrics.lightning_time! && data.until - metrics.lightning_time! <= 1800) {
      state = 'lightning';
      description = 'Lightning detected within the last 30 minutes';
    } else if (Number.isFinite(metrics.rainratein) && metrics.rainratein! > 0) {
      state = 'rain';
      description = 'Rain detected';
    } else if (Math.max(metrics.windspeedmph ?? 0, metrics.windgustmph ?? 0) >= 20) {
      state = 'wind';
      description = 'Strong wind detected';
    } else if (Number.isFinite(solar) && solar! >= 0) {
      if (phase === 'night') {
        state = 'night';
        description = 'Nighttime';
      } else if (solar! >= 400) {
        state = 'sun';
        description = 'Strong sunlight';
      } else if (solar! >= 100) {
        state = 'mixed';
        description = 'Moderate sunlight';
      } else {
        state = 'cloud';
        description = 'Low sunlight; cloud cover cannot be determined';
      }
    } else {
      description = 'Not enough sensor data to estimate conditions';
    }
    // Keep the weather symbol in both phases, and leave missing or stale readings neutral.
    if (['rain', 'wind', 'lightning'].includes(state) && phase !== 'unknown') {
      state += '-' + phase;
      description += phase === 'night' ? ' — nighttime' : ' — daytime';
    }
  }
  logo.src = 'conditions/' + state + '.svg';
  logo.alt = description;
  // Keep the large outdoor overview synchronized with the same measured-condition estimate.
  for (const icon of document.querySelectorAll<HTMLImageElement>('.hero-condition-icon')) {
    icon.src = logo.src;
  }
  for (const label of document.querySelectorAll<HTMLElement>('.hero-condition-label')) {
    label.textContent = description;
  }
  logo.title = description + '. Estimated from station readings and solar position, not a forecast.';
}