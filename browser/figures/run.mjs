/**
 * Browser checks of the figure runtime with the showcase course of the specification.
 *   node browser/figures/run.mjs [--only survey,...] [--shots DIR]
 * Run `npm run build` first. MCF_SPEC_ROOT names the specification (default test/vendor/mcf-spec).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { compile } from '../../dist/src/compiler.js';
import { launch, serve, STRICT } from './harness.mjs';
import { conditions, host, speed } from './conditions.mjs';
import { controls, questions, touch } from './interactions.mjs';
import { survey } from './survey.mjs';

const { values: options } = parseArgs({
  options: { only: { type: 'string' }, shots: { type: 'string' } },
});
const parts = { survey, controls, questions, touch, conditions, host, speed };
const chosen = options.only?.split(',') ?? Object.keys(parts);

let passed = 0;
const failures = [];
const check = (name, ok, detail) => {
  if (ok) passed++;
  else {
    failures.push(name);
    process.stdout.write(
      `FAIL ${name}${detail?.length ? `\n  ${[detail].flat().join('\n  ')}` : ''}\n`,
    );
  }
};

const specification = path.resolve(process.env.MCF_SPEC_ROOT ?? 'test/vendor/mcf-spec');
const course = path.join(specification, 'courses/interactive-showcase');
const output = await mkdtemp(path.join(tmpdir(), 'mcf-figures-'));
const { warn } = console;
console.warn = () => undefined; // KaTeX notes about units in the course
const { directory } = await compile(course, output);
console.warn = warn;
const folders = { '/course/': directory, '/dist/': path.resolve('dist') };
// Pictures are taken with the `style` attributes of KaTeX allowed, so that formulas look right.
const server = await serve(
  folders,
  { '/large.css': ':root { font-size: 200%; }' },
  options.shots ? `${STRICT}; style-src-attr 'unsafe-inline'` : STRICT,
);
const browser = await launch();
try {
  for (const name of chosen) {
    const before = passed + failures.length;
    const start = Date.now();
    try {
      await parts[name]({
        browser,
        origin: server.origin,
        folder: directory,
        course,
        folders,
        say: (text) => process.stdout.write(`${text}\n`),
        shots: options.shots,
        check,
      });
    } catch (error) {
      check(`${name} ran to its end`, false, String(error.stack ?? error).slice(0, 900));
    }
    process.stdout.write(
      `${name}: ${passed + failures.length - before} checks, ${Math.round((Date.now() - start) / 1000)} s\n`,
    );
  }
} finally {
  await browser.close();
  server.close();
  await rm(output, { recursive: true, force: true });
}
process.stdout.write(`${passed} passed, ${failures.length} failed\n`);
process.exitCode = failures.length ? 1 : 0;
