/**
 * Bundles src/interactive into dist/interactive: figures.js (a classic script that defines
 * MCFFigures), figures.mjs (the same as a module), and figures.css. Prints the sizes.
 */
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { gzipSync } from 'node:zlib';

const out = process.argv[2] ?? 'dist/interactive';
const common = { bundle: true, minify: true, target: ['es2022'], legalComments: 'none' };
await Promise.all([
  build({
    ...common,
    entryPoints: ['src/interactive/index.ts'],
    format: 'iife',
    globalName: 'MCFFigures',
    outfile: `${out}/figures.js`,
  }),
  build({
    ...common,
    entryPoints: ['src/interactive/index.ts'],
    format: 'esm',
    outfile: `${out}/figures.mjs`,
  }),
  build({
    ...common,
    // Keep one declaration of every property; nesting stays as it is written.
    target: ['chrome118', 'firefox121', 'safari16.4'],
    entryPoints: ['src/interactive/figures.css'],
    outfile: `${out}/figures.css`,
  }),
]);
for (const name of ['figures.js', 'figures.mjs', 'figures.css']) {
  const bytes = await readFile(`${out}/${name}`);
  process.stdout.write(
    `${name}: ${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} gzip\n`,
  );
}
