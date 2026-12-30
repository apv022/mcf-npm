import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateCapabilities, validatePackage } from '../src/package.js';
import { evaluateResponse } from '../src/evaluate.js';
import { downlevel, writePackage } from '../src/downlevel.js';
import { fallbacksOf, lessonFeatures } from '../src/features.js';
import { parseLabel } from '../src/interactive/label.js';
import { parseCsv } from '../src/interactive/model.js';
import type { Diagnostic, Figure } from '../src/model.js';
import { context, parseLesson11, type Context } from '../src/parser11.js';
import { countText, normalizeText } from '../src/scoring.js';
import * as version12 from '../src/version12.js';
import { parseMcfYaml, parseYaml } from '../src/yaml-profile.js';

// The expression, model, and mark cases run in test/interactive.
const spec = process.env.MCF_SPEC_ROOT ?? path.resolve('test/vendor/mcf-spec');
const read = async (name: string): Promise<any> => {
  const text = await fs.readFile(path.join(spec, 'conformance/1.2', name), 'utf8');
  if (name.endsWith('.json')) return JSON.parse(text);
  // The case files follow the scalar rules of Section 4 but may use what the profile forbids.
  const issues: Diagnostic[] = [];
  const value = parseMcfYaml(text, name, issues, undefined, { strictScalars: true });
  assert.deepEqual(issues, []);
  return value;
};
const ctx12 = (options: Partial<Context> = {}) => context({ v12: version12, ...options });
const codes = (issues: Diagnostic[]) =>
  [...new Set(issues.filter((item) => item.severity === 'error').map((item) => item.code))].sort();
const said = (issues: Diagnostic[]) =>
  issues.map((item) => `${item.code} ${item.message}`).join('; ');
/** Fences hold JSON, which is YAML, so that case objects need no writer. */
const fence = (info: string, value: unknown) =>
  `\`\`\`mcf-${info}\n${JSON.stringify(value)}\n\`\`\`\n`;
const lessonOf = (body: string) =>
  `---\nid: lesson\ntitle: Lesson\n---\n:::mcf-activity\ntype: practice\nid: a\n:::\n${body}${body.endsWith('\n') ? '' : '\n'}:::mcf-end\n`;
async function expectCodes(id: string, source: string, expected: string[] = []) {
  const ctx = ctx12();
  const lesson = await parseLesson11(source, 'lesson.mcf', ctx);
  assert.deepEqual(codes(ctx.issues), [...expected].sort(), `${id}: ${said(ctx.issues)}`);
  return lesson;
}

test('1.2 packages, archives, and fixtures', async () => {
  for (const item of (await read('suite.yaml')).packages) {
    const result = await validatePackage(path.join(spec, item.path));
    assert.deepEqual(codes(result.diagnostics), item.expected ?? [], item.path);
    assert.equal(result.valid, !item.expected, `${item.path}: ${said(result.diagnostics)}`);
  }
});

test('1.2 figure cases', async () => {
  for (const file of ['figure-cases.yaml', 'limit-cases.json'])
    for (const item of (await read(file)).cases)
      await expectCodes(
        item.id,
        lessonOf(fence('figure', item.figure)),
        item.valid ? [] : (item.expected ?? ['MCF_FIGURE_LIMIT_EXCEEDED']),
      );
});

test('1.2 question and steps cases', async () => {
  for (const [file, key] of [
    ['question-cases.yaml', 'question'],
    ['steps-cases.yaml', 'steps'],
  ] as const) {
    const { figures, cases } = await read(file);
    const before = figures.map((figure: unknown) => fence('figure', figure)).join('');
    for (const item of cases)
      await expectCodes(item.id, lessonOf(before + fence(key, item[key])), item.expected);
  }
});

test('1.2 lesson cases: codes, blocks, and features', async () => {
  const { cases, fallbacks } = await read('lesson-cases.yaml');
  for (const item of cases) {
    const lesson = await expectCodes(item.id, item.lesson ?? lessonOf(item.body), item.expected);
    if (item.blocks) assert.deepEqual(lesson.activities[0]!.blocks, item.blocks, item.id);
    if (item.features) {
      const found = lessonFeatures(lesson);
      assert.deepEqual(found.features, item.features, item.id);
      assert.deepEqual(found.question_types, item.question_types, item.id);
    }
  }
  for (const item of fallbacks) {
    const lesson = await expectCodes(item.id, lessonOf(item.body));
    const found = fallbacksOf(lesson, item.reader);
    assert.deepEqual(found.map((entry) => entry.object_id).sort(), item.fallback, item.id);
    assert.ok(found.every((entry) => entry.code === 'MCF_FEATURE_FALLBACK'));
    assert.ok(found.every((entry) => entry.severity === 'info'));
  }
});

test('1.2 evaluation cases', async () => {
  const { figures, cases } = await read('evaluation-cases.yaml');
  for (const item of cases) {
    const figure = figures.find((entry: Figure) => entry.id === item.question.figure);
    for (const { response, result, feedback = [] } of item.responses) {
      const found = evaluateResponse(item.question, response, { figure });
      const label = `${item.id} ${JSON.stringify(response)}`;
      assert.equal(found.status, result[0], label);
      if (result[1] === null) assert.equal(found.fraction, null, label);
      else assert.ok(Math.abs(found.fraction! - result[1]) <= 1e-12, `${label} ${found.fraction}`);
      assert.deepEqual(found.feedback, feedback, label);
    }
  }
});

test('1.2 text cases: label text, counting, normalization, and scalars', async () => {
  const { labels, counts, normalization, scalars, csv } = await read('text-cases.yaml');
  for (const item of csv) {
    if (item.invalid) assert.throws(() => parseCsv(item.text, item.columns), item.id);
    else assert.deepEqual(parseCsv(item.text, item.columns), item.rows, item.id);
  }
  for (const item of labels)
    assert.deepEqual(
      parseLabel(item.source).map((run) => [run.script, run.text]),
      item.runs,
      item.id,
    );
  for (const item of counts) {
    const found = countText(item.text, item.find ?? []);
    assert.equal(found.words, item.words, item.id);
    assert.equal(found.sentences, item.sentences, item.id);
    if (item.find) assert.equal(found.keywords, item.keywords, item.id);
  }
  for (const item of normalization)
    assert.equal(normalizeText(item.text, item.options), item.expected, item.id);
  for (const item of scalars) {
    const issues: Diagnostic[] = [];
    const found = parseYaml(item.text, 'case.yaml', issues, undefined, { strictScalars: true });
    assert.equal(found.valid, !item.invalid, item.text);
    if (!item.invalid) assert.deepEqual(found.value, { v: item.json }, item.text);
  }
});

test('1.2 capability documents', async () => {
  for (const item of (await read('capability-cases.yaml')).cases)
    assert.equal((await validateCapabilities(item.value)).length === 0, item.valid, item.id);
});

test('1.2 downlevel writer: valid 1.1 packages, the expected text, and the report', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mcf-downlevel-'));
  for (const [index, item] of (await read('suite.yaml')).downlevel.entries()) {
    const { files, report } = await downlevel(path.join(spec, item.input));
    const output = path.join(folder, String(index));
    await writePackage(files, output);
    const result = await validatePackage(output, { expectedVersion: '1.1' });
    assert.equal(result.valid, true, `${item.input}: ${said(result.diagnostics)}`);
    if (item.report)
      assert.deepEqual(
        report.map(({ file, object, type }) => ({ file, object, type })),
        item.report,
      );
    for (const [file, bytes] of files)
      if (file.endsWith('.yaml')) {
        const text = new TextDecoder().decode(bytes);
        const strict = parseYaml(text, file, [], undefined, { strictScalars: true });
        assert.deepEqual(parseYaml(text, file, []).value, strict.value, file);
      }
    if (!item.expected) continue;
    const expected = await validatePackage(path.join(spec, item.expected));
    // Blank lines next to an MCF fence do not count.
    const blocks = (text: string) =>
      /<div data-mcf-/.test(text)
        ? text.replace(/\n*(<div data-mcf-[^\n]*<\/div>)\n*/g, '\n$1\n').trim()
        : text;
    const plain = (value: unknown) =>
      JSON.parse(
        JSON.stringify(value, (key, part) =>
          ['root', 'diagnostics', 'sourceType'].includes(key)
            ? undefined
            : typeof part === 'string'
              ? blocks(part)
              : part,
        ),
      );
    assert.deepEqual(plain(result.package), plain(expected.package));
  }
});
