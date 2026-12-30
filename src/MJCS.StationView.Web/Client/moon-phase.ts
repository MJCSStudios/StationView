/** @file Approximate lunar phase indicator based on elapsed synodic months. */

/** Estimate the eight standard phases from a reference new moon and mean synodic month.
 * Reference: https://eclipse.gsfc.nasa.gov/phase/phases1901.html (2000-01-06 18:14 UTC).
 * This compact calendar approximation is not a precise lunar ephemeris.
 * @param unixSeconds - Instant to display, expressed as Unix seconds.
 */
function updateMoonPhase(unixSeconds: number): void {
  const elapsedDays = (unixSeconds * 1000 - Date.UTC(2000, 0, 6, 18, 14)) / 86400000;
  // Normalize the remainder for dates before the reference new moon as well.
  const fraction = ((elapsedDays / 29.530588853 % 1) + 1) % 1;
  const index = Math.round(fraction * 8) % 8;
  const names = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous',
    'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
  // The illuminated side is schematic, with waxing on the right.
  const paths = [
    '',
    'M20 2A18 18 0 0 1 20 38A12.7 18 0 0 0 20 2Z',
    'M20 2A18 18 0 0 1 20 38Z',
    'M20 2A18 18 0 0 1 20 38A12.7 18 0 0 1 20 2Z',
    'M20 2A18 18 0 1 1 20 38A18 18 0 1 1 20 2Z',
    'M20 2A18 18 0 0 0 20 38A12.7 18 0 0 0 20 2Z',
    'M20 2A18 18 0 0 0 20 38Z',
    'M20 2A18 18 0 0 0 20 38A12.7 18 0 0 1 20 2Z'
  ];
  const illumination = Math.round((1 - Math.cos(2 * Math.PI * fraction)) * 50);
  const label = names[index] + ' · approximately ' + illumination + '% illuminated';
  const indicator = requiredElement<HTMLElement>('#moon-phase');
  indicator.title = label;
  indicator.setAttribute('aria-label', label);
  requiredElement<SVGPathElement>('#moon-illuminated').setAttribute('d', paths[index]);
}
