import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';

// The browser runtime is implementation-independent. Keeping TypeScript as the
// sole editable source avoids subtle scoring and persistence drift between
// compiler outputs; Python packages the generated browser assets verbatim.
const pythonReader = path.resolve('../mcf-python/src/mcf_compiler/assets/reader');
await mkdir(path.join(pythonReader, 'styles'), { recursive: true });
await Promise.all([
  cp('dist/reader/player.js', path.join(pythonReader, 'player.js')),
  cp('dist/reader/library.js', path.join(pythonReader, 'library.js')),
  cp('src/reader/styles', path.join(pythonReader, 'styles'), {
    recursive: true,
    force: true,
  }),
]);
