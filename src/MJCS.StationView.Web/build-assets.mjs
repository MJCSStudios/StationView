import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const root = dirname(fileURLToPath(import.meta.url));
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
for (const [source, target] of files) {
  const input = resolve(root, 'node_modules', source);
  const output = resolve(root, 'wwwroot/vendor', target);
  mkdirSync(dirname(output), { recursive: true });
  if (!existsSync(output) || !readFileSync(input).equals(readFileSync(output))) copyFileSync(input, output);
}
// Bootstrap 6 ships ES modules. Expose the official bundled components to our existing
// global TypeScript dashboard without importing anything from a CDN at runtime.
const result = buildSync({
  entryPoints: [resolve(root, 'node_modules/bootstrap/dist/js/bootstrap.bundle.min.js')],
  bundle: true, format: 'iife', globalName: 'bootstrap', minify: true,
  legalComments: 'eof', target: 'es2022', write: false
});
const output = resolve(root, 'wwwroot/vendor/bootstrap/bootstrap.bundle.min.js');
const compiled = result.outputFiles[0].contents;
if (!existsSync(output) || !readFileSync(output).equals(compiled)) writeFileSync(output, compiled);
