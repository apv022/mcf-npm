import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const cli = path.resolve('dist/src/cli.js');
const spec = process.env.MCF_SPEC_ROOT ?? path.resolve('test/vendor/mcf-spec');
function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

test('CLI expected-version, JSON diagnostics, inspect, and capabilities', () => {
  const course = path.join(spec, 'courses/minimal');
  const mismatch = run('validate', course, '--expected-version', '1.0', '--format', 'json');
  assert.equal(mismatch.status, 3);
  assert.match(mismatch.stdout, /MCF_VERSION_UNSUPPORTED/);

  const inspect = run('inspect', course, '--format', 'json');
  assert.equal(inspect.status, 0, inspect.stderr);
  assert.equal(JSON.parse(inspect.stdout).mcf, '1.1');

  const declaration = run('capabilities');
  assert.equal(declaration.status, 0, declaration.stderr);
  assert.deepEqual(JSON.parse(declaration.stdout).mcf_versions, ['1.0', '1.1', '1.2-rc.1']);
});

test('CLI reports unsupported required extensions with its dedicated status', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcf-cli-extension-'));
  await fs.writeFile(
    path.join(root, 'manifest.yaml'),
    `mcf: "1.1"
kind: lesson
id: required-extension
title: Required extension
language: en
entry: lesson.mcf
extensions:
  org.example.required:
    required: true
    data: {}
`,
  );
  await fs.writeFile(
    path.join(root, 'lesson.mcf'),
    `---
id: lesson
title: Lesson
---

:::mcf-activity
type: notes
id: notes
:::

Content.

:::mcf-end
`,
  );
  const result = run('validate', root, '--format', 'json');
  assert.equal(result.status, 4);
  assert.match(result.stdout, /MCF_EXTENSION_REQUIRED_UNSUPPORTED/);
});

test('CLI compiles MCF 1.1 module and lesson packages', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcf-cli-package-kinds-'));
  for (const kind of ['module', 'lesson']) {
    const result = run(
      'compile',
      path.join(spec, 'fixtures/valid', kind),
      '--output',
      path.join(root, kind),
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Compiled MCF 1\.1/);
    const packageId = kind === 'module' ? 'example-module' : 'standalone-lesson';
    await fs.access(path.join(root, kind, packageId, 'index.html'));
  }
});
