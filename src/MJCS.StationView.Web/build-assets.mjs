/**
 * Prepares local third-party assets used by the dashboard. Run after restoring
 * npm dependencies: copies selected styles, scripts, icons, and licenses into
 * wwwroot/vendor, then bundles Bootstrap for the dashboard global script scope.
 * Existing outputs are written only when their contents differ.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

// Resolve paths from this module so the build works from any working directory.
const root = dirname(fileURLToPath(import.meta.url));
// Each pair maps a package-relative input to a path under wwwroot/vendor.
// Include licenses and the CSS source map alongside the runtime assets.
const files = [
  ['bootstrap/dist/css/bootstrap.min.css', 'bootstrap/bootstrap.min.css'],
  ['bootstrap/dist/css/bootstrap.min.css.map', 'bootstrap/bootstrap.min.css.map'],
  ['bootstrap/LICENSE', 'bootstrap/LICENSE'],
  ['canvas-gauges/gauge.min.js', 'canvas-gauges/gauge.min.js'],
  ['canvas-gauges/LICENSE', 'canvas-gauges/LICENSE'],
  ['bootstrap-icons/icons/pause-fill.svg', 'bootstrap-icons/pause-fill.svg'],
  ['bootstrap-icons/icons/play-fill.svg', 'bootstrap-icons/play-fill.svg'],
  ['bootstrap-icons/icons/arrow-clockwise.svg', 'bootstrap-icons/arrow-clockwise.svg'],
  ['bootstrap-icons/icons/gear.svg', 'bootstrap-icons/gear.svg'],
  ['bootstrap-icons/icons/x-lg.svg', 'bootstrap-icons/x-lg.svg'],
  ['bootstrap-icons/icons/grip-vertical.svg', 'bootstrap-icons/grip-vertical.svg'],
  ['bootstrap-icons/LICENSE', 'bootstrap-icons/LICENSE'],
  ['vanilla-calendar-pro/LICENSE', 'bootstrap/LICENSE.vanilla-calendar-pro']
];
// Create destination directories as needed and preserve unchanged file timestamps.
for (const [source, target] of files) {
  const input = resolve(root, 'node_modules', source);
  const output = resolve(root, 'wwwroot/vendor', target);
  mkdirSync(dirname(output), { recursive: true });
  if (!existsSync(output) || !readFileSync(input).equals(readFileSync(output))) copyFileSync(input, output);
}
// Bootstrap 6 ships ES modules. Expose the official bundled components to our existing
// global TypeScript dashboard without importing anything from a CDN at runtime.
// Build in memory to compare bytes before writing. Keep legal notices in the
// bundle and expose exports as window.bootstrap through the named IIFE.
const result = buildSync({
  entryPoints: [resolve(root, 'node_modules/bootstrap/dist/js/bootstrap.bundle.min.js')],
  bundle: true, format: 'iife', globalName: 'bootstrap', minify: true,
  legalComments: 'eof', target: 'es2022', write: false
});
// Apply the same content comparison to the generated bundle as to copied assets.
const output = resolve(root, 'wwwroot/vendor/bootstrap/bootstrap.bundle.min.js');
const compiled = result.outputFiles[0].contents;
if (!existsSync(output) || !readFileSync(output).equals(compiled)) writeFileSync(output, compiled);
