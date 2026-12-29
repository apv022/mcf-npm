import { build } from 'esbuild';
import { cp, mkdir } from 'node:fs/promises';

await mkdir('dist/reader', { recursive: true });
const bundle = (entry, name, minify = false) =>
  build({
    entryPoints: [`src/reader/${entry}.ts`],
    bundle: true,
    format: 'iife',
    target: 'es2020',
    outfile: `dist/reader/${name}.js`,
    minify,
  });
await Promise.all([
  // Courses without figures, steps, or the question types of 1.2 get the small player.
  bundle('main', 'player'),
  bundle('main12', 'player12', true),
  bundle('library', 'library'),
  // Written by build-interactive.mjs, which runs first.
  cp('dist/interactive/figures.css', 'dist/reader/runtime.css'),
  cp('src/reader/styles', 'dist/reader/styles', { recursive: true }),
]);
