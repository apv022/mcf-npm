import path from 'node:path';
import process from 'node:process';
import { compile } from '../dist/src/compiler.js';

const specification = process.env.MCF_SPEC_ROOT
  ? path.resolve(process.env.MCF_SPEC_ROOT)
  : path.resolve('test/vendor/mcf-spec');

await compile('examples/showcase', '.browser-courses');
await compile(path.join(specification, 'courses/feature-showcase'), '.browser-courses');
