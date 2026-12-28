import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { compile, compileSingleFile } from '../src/compiler.js';
import type { Diagnostic } from '../src/model.js';
import { validateCapabilityDeclaration, validatePackage } from '../src/package.js';
import { context, parseLesson11, parseQuestion11 } from '../src/parser11.js';
import { parseMcfYaml } from '../src/yaml-profile.js';

const spec = process.env.MCF_SPEC_ROOT ?? path.resolve('test/vendor/mcf-spec');
const fixture = (...parts: string[]) => path.join(spec, ...parts);

async function yaml(file: string): Promise<any> {
  return parse(await fs.readFile(file, 'utf8'));
}

test('canonical suite valid packages and principal invalid diagnostics', async () => {
  const suite = await yaml(fixture('conformance/suite.yaml'));
  for (const item of suite.valid) {
    const result = await validatePackage(fixture(item.path));
    assert.equal(
      result.valid,
      true,
      `${item.path}: ${result.diagnostics.map((entry) => `${entry.code} ${entry.message}`).join('; ')}`,
    );
  }
  for (const item of suite.invalid) {
    const result = await validatePackage(fixture(item.path));
    assert.equal(result.valid, false, item.path);
    const codes = result.diagnostics.map((entry) => entry.code);
    for (const expected of item.expected)
      assert.ok(codes.includes(expected), `${item.path}: expected ${expected}, got ${codes}`);
  }
});

test('canonical restricted YAML cases', async () => {
  const cases = (await yaml(fixture('conformance/yaml-cases.yaml'))).cases;
  for (const item of cases) {
    const issues: Diagnostic[] = [];
    parseMcfYaml(item.text, `${item.id}.yaml`, issues);
    assert.equal(
      !issues.some((entry) => entry.severity === 'error'),
      item.valid,
      `${item.id}: ${issues.map((entry) => entry.message).join('; ')}`,
    );
  }
});

test('canonical question and activity matrices', async () => {
  const questionCases = (await yaml(fixture('conformance/question-cases.yaml'))).cases;
  for (const item of questionCases) {
    const issues: Diagnostic[] = [];
    parseQuestion11(item.question, { ctx: context({ issues }), file: `${item.id}.mcf` });
    const codes = issues.map((entry) => entry.code);
    if (item.valid)
      assert.equal(
        issues.some((entry) => entry.severity === 'error'),
        false,
        item.id,
      );
    else
      for (const expected of item.expected)
        assert.ok(codes.includes(expected), `${item.id}: ${codes}`);
  }
  const activityCases = (await yaml(fixture('conformance/activity-cases.yaml'))).cases;
  for (const item of activityCases) {
    const issues: Diagnostic[] = [];
    const header = Object.entries(item.activity)
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
      .join('\n');
    await parseLesson11(
      `---\nid: lesson\ntitle: Lesson\n---\n\n:::mcf-activity\n${header}\n:::\n\nContent.\n\n:::mcf-end\n`,
      `${item.id}.mcf`,
      context({ issues }),
    );
    const codes = issues.map((entry) => entry.code);
    if (item.valid)
      assert.equal(
        issues.some((entry) => entry.severity === 'error'),
        false,
        item.id,
      );
    else
      for (const expected of item.expected)
        assert.ok(codes.includes(expected), `${item.id}: ${codes}`);
  }
});

test('canonical capability declarations', async () => {
  const cases = (await yaml(fixture('conformance/capability-cases.yaml'))).cases;
  for (const [index, item] of cases.entries())
    assert.equal(
      validateCapabilityDeclaration(item.value).length === 0,
      item.valid,
      `capability case ${index}`,
    );
});

test('both versions compile to equivalent directory and standalone modes without mutation', async () => {
  const inputs = [fixture('fixtures/valid/1.0/minimal'), fixture('courses/minimal')];
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'mcf-dual-compile-'));
  for (const [index, input] of inputs.entries()) {
    const manifestBefore = await fs.readFile(path.join(input, 'manifest.yaml'));
    const directory = await compile(input, path.join(output, `directory-${index}`));
    const standalone = await compileSingleFile(
      input,
      path.join(output, `standalone-${index}.html`),
    );
    const courseJson = await fs.readFile(path.join(directory.directory, 'course.json'), 'utf8');
    const html = await fs.readFile(standalone.file, 'utf8');
    assert.match(courseJson, new RegExp(`"mcf": "${index ? '1.1' : '1.0'}"`));
    assert.match(html, /Hello, MCF/);
    assert.deepEqual(await fs.readFile(path.join(input, 'manifest.yaml')), manifestBefore);
  }
});

test('Node one-file local images retain an embedded src', async () => {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'mcf-image-src-'));
  const standalone = await compileSingleFile(
    fixture('courses/feature-showcase'),
    path.join(output, 'showcase.html'),
  );
  const html = await fs.readFile(standalone.file, 'utf8');
  assert.match(html, /<img src="data:image\/svg\+xml;base64,[^"]+"/);
  assert.doesNotMatch(html, /<img(?![^>]*\ssrc=)[^>]*>/);
});
