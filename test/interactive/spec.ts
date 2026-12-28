import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

/** The specification checkout, or the copy that the package keeps for its tests. */
const root = [process.env.MCF_SPEC_ROOT, '../mcf-spec', 'test/vendor/mcf-spec']
  .filter((entry): entry is string => !!entry)
  .map((entry) => path.resolve(entry))
  .find((entry) => fs.existsSync(path.join(entry, 'conformance/1.2')));

export const specFile = (name: string): string => {
  if (!root) throw new Error('Set MCF_SPEC_ROOT to a checkout of mcf-spec with conformance/1.2.');
  return path.join(root, name);
};
export const conformance = (name: string): any =>
  parse(fs.readFileSync(specFile(`conformance/1.2/${name}`), 'utf8'));
export const agree = (a: unknown, b: number, absolute = 1e-12, relative = 1e-9): boolean =>
  typeof a === 'number' && Math.abs(a - b) <= absolute + relative * Math.abs(b);
