/** Defects of mcf-npm 1.1.0 that docs/COMPARISON.md of mcf-go lists, one test for each. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { validatePackage } from '../src/package.js';
import type { LessonPackage, QuestionBankPackage } from '../src/model.js';
import { earnedPoints, evaluateQuestion, responseComplete } from '../src/reader/questions.js';
import { withinTolerance } from '../src/scoring.js';

const MANIFEST = "mcf: '1.1'\nkind: lesson\nid: p\ntitle: P\nlanguage: en\nentry: lesson.mcf\n";
const lesson = (body: string, front = '', header = 'type: practice\nid: a') =>
  `---\nid: lesson\ntitle: Lesson\n${front}---\n:::mcf-activity\n${header}\n:::\n${body}\n:::mcf-end\n`;
const question = (yaml: string) => `\`\`\`mcf-question\n${yaml}\n\`\`\``;

async function write(files: Record<string, string | Uint8Array>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcf-regression-'));
  for (const [name, data] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), data);
  }
  return root;
}
const check = async (files: Record<string, string | Uint8Array>) =>
  validatePackage(await write({ 'manifest.yaml': MANIFEST, ...files }));
/** The error codes of a lesson package, sorted. */
async function codes(source: string, files: Record<string, string> = {}): Promise<string[]> {
  const result = await check({ 'lesson.mcf': source, ...files });
  const errors = result.diagnostics.filter((item) => item.severity === 'error');
  assert.equal(result.valid, !errors.length);
  return [...new Set(errors.map((item) => item.code))].sort();
}

test('an end marker in a code block does not end the activity', async () => {
  const body = '```text\n:::mcf-end\n:::mcf-activity\n```js\n:::mcf-end\n```\nAfter.';
  const result = await check({ 'lesson.mcf': lesson(body) });
  assert.equal(result.valid, true);
  assert.equal((result.package as LessonPackage).lesson.activities[0].content, body);
});

test('a question fence shown inside another fence is text', async () => {
  const body = `\`\`\`\`markdown\n${question('not: a question')}\n\`\`\`\``;
  const result = await check({ 'lesson.mcf': lesson(body) });
  assert.equal(result.valid, true);
  assert.deepEqual((result.package as LessonPackage).lesson.activities[0].questions, []);
});

test('a fence that stays open leaves the activity open', async () => {
  assert.deepEqual(await codes(lesson('```text\nx')), ['MCF_ACTIVITY_UNTERMINATED']);
});

test('comments outside activities may span lines; text after one is content', async () => {
  const source = lesson('Text.');
  const comments = '<!-- one --> <!-- two\n:::mcf-activity\nlines -->\n';
  assert.deepEqual(await codes(source.replace(':::mcf-activity', `${comments}$&`)), []);
  assert.deepEqual(await codes(`${source}<!-- x --> text\n`), [
    'MCF_LESSON_CONTENT_OUTSIDE_ACTIVITY',
  ]);
  assert.deepEqual(await codes(`${source}<!-- open\n`), ['MCF_LESSON_CONTENT_OUTSIDE_ACTIVITY']);
});

test('a lone carriage return is refused also beside CRLF lines', async () => {
  const mixed = lesson('One\rtwo.').replace(/\n/g, '\r\n');
  assert.deepEqual(await codes(mixed), ['MCF_LESSON_FRONTMATTER_INVALID']);
  assert.deepEqual(await codes(lesson('Text.').replace(/\n/g, '\r\n')), []);
});

test('links: http, percent encoding, fragments, code, math, and unsafe schemes', async () => {
  const files = { 'assets/a b.txt': 'x' };
  assert.deepEqual(
    await codes(
      lesson(
        '[a](http://example.org) [b](assets/a%20b.txt#part) `[c](none.txt)` $[d](none.txt)$ <mailto:a@example.org>',
      ),
      files,
    ),
    [],
  );
  assert.deepEqual(await codes(lesson('[a](none.txt)')), ['MCF_FILE_MISSING']);
  assert.deepEqual(await codes(lesson('[a](../../x.txt)')), ['MCF_PATH_TRAVERSAL']);
  for (const target of ['JavaScript:alert(1)', 'java&#115;cript:alert(1)', 'data:text/html,x'])
    assert.deepEqual(await codes(lesson(`[a](${target})`)), ['MCF_SECURITY_POLICY_REJECTED']);
});

test('links in feedback are checked', async () => {
  const yaml = 'id: q\ntype: multiple_choice\nprompt: P\nanswer: a\noptions:\n';
  const options = "  - {id: a, text: A, feedback: '![x](none.png)'}\n  - {id: b, text: B}";
  assert.deepEqual(await codes(lesson(question(yaml + options))), ['MCF_FILE_MISSING']);
});

test('empty YAML documents are reported and do not crash', async () => {
  assert.deepEqual(await codes(lesson(question(''))), ['MCF_QUESTION_YAML_INVALID']);
  assert.deepEqual(await codes(lesson(question('# only a comment'))), [
    'MCF_QUESTION_YAML_INVALID',
  ]);
  assert.deepEqual(await codes(lesson('Text.', '', '# nothing')), ['MCF_ACTIVITY_HEADER_INVALID']);
  const empty = await check({ 'manifest.yaml': '# nothing\n' });
  assert.deepEqual(
    empty.diagnostics.map((item) => item.code),
    ['MCF_SCHEMA_INVALID'],
  );
});

test('YAML: control characters, aliases, deep nesting, and text that is not UTF-8', async () => {
  const bad = ['description: "a\u0001"', 'description: &a x', `keywords: ${'['.repeat(20000)}`];
  for (const line of bad) {
    const result = await check({ 'manifest.yaml': MANIFEST + line });
    assert.deepEqual(
      [...new Set(result.diagnostics.map((item) => item.code))].slice(0, 1),
      ['MCF_YAML_INVALID'],
      line.slice(0, 20),
    );
  }
  const latin = Buffer.from(MANIFEST.replace('title: P', 'title: \u00e9'), 'latin1');
  assert.deepEqual(
    (await check({ 'manifest.yaml': latin })).diagnostics.map((item) => item.code),
    ['MCF_YAML_INVALID'],
  );
});

test('rules of the published schemas', async () => {
  const manifest: Array<[string, string]> = [
    ['estimated_duration: 45 minutes', 'MCF_SCHEMA_INVALID'],
    ['level: {identifier: x}', 'MCF_SCHEMA_INVALID'],
    ['level: {label: x, uri: not a uri}', 'MCF_SCHEMA_INVALID'],
    ['learning_outcomes: [text]', 'MCF_SCHEMA_INVALID'],
    ['description: null', 'MCF_SCHEMA_INVALID'],
    ['relationships: [{type: other, package: x}]', 'MCF_SCHEMA_INVALID'],
    ['relationships: [{type: requires, package: x, note: y}]', 'MCF_SCHEMA_INVALID'],
    ['cover: assets/none.png', 'MCF_FILE_MISSING'],
    ['cover: ../x.png', 'MCF_PATH_TRAVERSAL'],
  ];
  for (const [line, code] of manifest) {
    const result = await check({
      'manifest.yaml': `${MANIFEST}${line}\n`,
      'lesson.mcf': lesson('Text.'),
    });
    assert.deepEqual([...new Set(result.diagnostics.map((item) => item.code))], [code], line);
    assert.equal(result.diagnostics[0].location?.line, 7, line);
  }
  const entry = await check({
    'manifest.yaml': MANIFEST.replace('lesson.mcf', 'lesson.md'),
    'lesson.md': lesson('Text.'),
  });
  assert.equal(entry.valid, false);

  const fields = 'MCF_QUESTION_FIELDS_INVALID';
  const questions: Array<[string, string]> = [
    ['type: true_false\nanswer: true\ntolerance: 1', fields],
    ['type: true_false\nanswer: true\nhint: null', fields],
    ['type: essay\nkeywords: [a]\nminimum_keywords: 2', fields],
    [
      'type: multiple_select\noptions: [{id: a, text: A}, {id: b, text: B}]\nanswer: [a, a]',
      fields,
    ],
    ['type: multiple_choice\noptions: [{id: a, text: A}, {id: b, text: B}]\nanswer: [a]', fields],
    ['type: numeric\nanswer: 1\nlearning_outcomes: [x, x]', fields],
  ];
  for (const [yaml, code] of questions)
    assert.deepEqual(await codes(lesson(question(`id: q\nprompt: P\n${yaml}`))), [code], yaml);

  const completion = (rule: string) => codes(lesson('Text.', `completion: ${rule}\n`));
  assert.deepEqual(
    await completion('{all: [{activity: a, requirement: viewed, minimum_score: 1}]}'),
    ['MCF_COMPLETION_INVALID'],
  );
  assert.deepEqual(await completion('{all: [{activity: a, requirement: seen}]}'), [
    'MCF_COMPLETION_INVALID',
  ]);
});

test('a question bank keeps its header, and a reference its extensions', async () => {
  const root = await write({
    'manifest.yaml': MANIFEST.replace('kind: lesson', 'kind: question_bank').replace(
      'lesson.mcf',
      'bank.yaml',
    ),
    'bank.yaml':
      'id: basics\ntitle: Basics\ndescription: D\nquestions:\n  - {id: q, type: true_false, prompt: P, answer: true}\n',
  });
  const bank = (await validatePackage(root)).package as QuestionBankPackage;
  assert.deepEqual(bank.bank, { id: 'basics', title: 'Basics', description: 'D' });
  const reference =
    '```mcf-question-ref\nbank: b\nquestion: q\nextensions: {org.example.x: {required: false, data: 1}}\n```';
  const result = await check({ 'lesson.mcf': lesson(reference) });
  assert.deepEqual(
    (result.package as LessonPackage).lesson.activities[0].question_references?.[0].extensions,
    { 'org.example.x': { required: false, data: 1 } },
  );
  await fs.writeFile(path.join(root, 'bank.yaml'), 'id: Not Valid\ntitle: B\nquestions: []\n');
  const bad = await validatePackage(root);
  assert.deepEqual(bad.diagnostics.map((item) => item.code).sort(), [
    'MCF_ID_INVALID',
    'MCF_SCHEMA_INVALID',
  ]);
});

test('numbers: decimal tolerance and units', () => {
  assert.equal(withinTolerance(16.001, 16, 0.001), true);
  assert.equal(withinTolerance(16.0011, 16, 0.001), false);
  assert.equal(withinTolerance(1.1e-300, 1e-300, { relative: 0.1 }), true);
  const speed = { id: 'q', type: 'numeric', answer: 5, unit: 'm/s', points: 1, required: true };
  assert.equal(evaluateQuestion(speed, '5 m/s'), true);
  assert.equal(evaluateQuestion(speed, '5'), true);
  assert.equal(evaluateQuestion(speed, '5 km/h'), false);
  const { unit: _unit, ...plain } = speed;
  assert.equal(responseComplete(plain, '5 m'), false);
  assert.equal(responseComplete(speed, '1,5'), false);
});

test('partial scoring counts the entries of an incomplete answer', () => {
  const matching = {
    id: 'q',
    type: 'matching',
    premises: [{ id: 'a' }, { id: 'b' }],
    responses: [{ id: 'x' }, { id: 'y' }],
    answer: { a: 'x', b: 'y' },
    scoring: 'partial' as const,
    points: 2,
    required: true,
  };
  assert.equal(earnedPoints(matching, { a: 'x', b: '' }), 1);
  assert.equal(responseComplete(matching, { a: 'x', b: '' }), false);
});

// ---------------------------------------------------------------------------- archives

interface Damage {
  crc?: number;
  localName?: string;
  localSize?: number;
  flags?: number;
  method?: number;
  extra?: Buffer;
  mode?: number;
}
function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}
/** A small ZIP writer that can write contradictions. */
function zip(files: Array<[string, string, Damage?]>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text, damage = {}] of files) {
    const data = Buffer.from(text);
    const packed = deflateRawSync(data);
    const crc = damage.crc ?? crc32(data);
    const extra = damage.extra ?? Buffer.alloc(0);
    const head = (signature: number, named: string, size: number, middle: boolean) => {
      const bytes = Buffer.alloc(middle ? 46 : 30);
      bytes.writeUInt32LE(signature, 0);
      const at = middle ? 8 : 6;
      bytes.writeUInt16LE(damage.flags ?? 0, at);
      bytes.writeUInt16LE(damage.method ?? 8, at + 2);
      bytes.writeUInt32LE(crc, at + 8);
      bytes.writeUInt32LE(packed.length, at + 12);
      bytes.writeUInt32LE(size, at + 16);
      bytes.writeUInt16LE(Buffer.byteLength(named), at + 20);
      if (middle) {
        bytes.writeUInt16LE(extra.length, 30);
        bytes.writeUInt32LE(((damage.mode ?? 0) << 16) >>> 0, 38);
        bytes.writeUInt32LE(offset, 42);
      }
      return Buffer.concat([bytes, Buffer.from(named), middle ? extra : Buffer.alloc(0)]);
    };
    const own = Buffer.concat([
      head(0x04034b50, damage.localName ?? name, damage.localSize ?? data.length, false),
      packed,
    ]);
    central.push(head(0x02014b50, name, data.length, true));
    local.push(own);
    offset += own.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
async function archive(data: Uint8Array): Promise<string[]> {
  const root = await write({ 'p.mcf.zip': data });
  const result = await validatePackage(path.join(root, 'p.mcf.zip'));
  return result.diagnostics.map((item) => item.code);
}

test('archives whose directory and entries disagree are refused', async () => {
  const text = lesson('Text.');
  const one = (damage?: Damage, name = 'lesson.mcf') =>
    archive(
      zip([
        ['manifest.yaml', MANIFEST],
        [name, text, damage],
      ]),
    );
  assert.deepEqual(await one(), []);
  const field = (id: number, size: number) => {
    const bytes = Buffer.alloc(4 + size);
    bytes.writeUInt16LE(id, 0);
    bytes.writeUInt16LE(size, 2);
    return bytes;
  };
  const damages: Damage[] = [
    { crc: 1 },
    { localName: 'Lesson.mcf' },
    { localSize: 3 },
    { flags: 1 },
    { method: 99 },
    { extra: field(0x9901, 7) },
    { extra: field(0x7075, 9) },
    { mode: 0o120777 },
  ];
  for (const damage of damages)
    assert.deepEqual(await one(damage), ['MCF_ARCHIVE_INVALID'], JSON.stringify(damage));
  assert.deepEqual(await one({}, 'a\0b'), ['MCF_PATH_INVALID']);
  assert.deepEqual(await one({}, 'x/../../y'), ['MCF_PATH_TRAVERSAL']);
  assert.deepEqual(await one({}, 'MANIFEST.yaml'), ['MCF_SECURITY_POLICY_REJECTED']);
  assert.deepEqual(await one({}, 'manifest.yaml'), ['MCF_ARCHIVE_INVALID']);
});

test('damaged archives are reported and do not crash', async () => {
  const good = zip([['manifest.yaml', MANIFEST]]);
  // ZIP64 numbers that point outside the file made the old reader throw.
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(1n << 60n, 8);
  const end = Buffer.from(good.subarray(good.length - 22));
  end.writeUInt32LE(0xffffffff, 16);
  const huge = Buffer.concat([good.subarray(0, good.length - 22), locator, end]);
  assert.deepEqual(await archive(huge), ['MCF_ARCHIVE_INVALID']);
  let seed = 7;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  for (let round = 0; round < 300; round++) {
    const copy = Buffer.from(good);
    for (let k = 0; k < 3; k++) copy[random(copy.length)] = random(256);
    await archive(copy.subarray(0, random(4) ? copy.length : random(copy.length)));
  }
});

test('MCF 1.0 uses the lesson grammar and the codes of the catalog', async () => {
  const files = (source: string) => ({
    'manifest.yaml':
      "mcf: '1.0'\nid: c\ntitle: &t 2026-01-05\nlanguage: en\nversion: *t\nchapters: [{source: chapters/one}]\n",
    'chapters/one/chapter.yaml': 'id: one\ntitle: One\nlessons: [lessons/a.mcf]\n',
    'chapters/one/lessons/a.mcf': source,
  });
  // Aliases and unquoted dates are ordinary YAML 1.2; the restricted profile came with 1.1.
  const good = await check(files(lesson('```text\n:::mcf-end\n```')));
  assert.equal(good.valid, true, JSON.stringify(good.diagnostics));
  assert.equal(good.package?.title, '2026-01-05');
  const bad = await check(files(lesson(question('id: q\ntype: open_response\nprompt: P'))));
  assert.deepEqual(
    bad.diagnostics.map((item) => item.code),
    ['MCF_QUESTION_TYPE_UNSUPPORTED'],
  );
});
