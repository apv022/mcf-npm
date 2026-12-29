/** Faults of earlier builds that the conformance suite of 1.2-rc.1 does not cover. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { downlevel, writePackage } from '../src/downlevel.js';
import { evaluateExpression, WorkLimit } from '../src/interactive/expression.js';
import { DRAWING_OPERATIONS } from '../src/interactive/limits.js';
import { FigureProgram } from '../src/interactive/model.js';
import type { FigureSource } from '../src/interactive/types.js';
import { validatePackage } from '../src/package.js';

async function lesson(body: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcf-regression-'));
  await fs.writeFile(
    path.join(root, 'manifest.yaml'),
    'mcf: "1.2-rc.1"\nkind: lesson\nid: org.example.x\ntitle: T\nlanguage: en\nentry: lesson.mcf\n',
  );
  await fs.writeFile(
    path.join(root, 'lesson.mcf'),
    `---\nid: lesson\ntitle: Lesson\n---\n:::mcf-activity\ntype: practice\nid: a\n:::\n${body}\n:::mcf-end\n`,
  );
  return root;
}
const codes = async (body: string) =>
  (await validatePackage(await lesson(body))).diagnostics
    .filter((item) => item.severity === 'error')
    .map((item) => item.code);
const fence = (kind: string, text: string) => `\`\`\`mcf-${kind}\n${text}\n\`\`\`\n`;
const figure = (extra: object): FigureSource =>
  ({ id: 'f', description: 'D', views: [], ...extra }) as unknown as FigureSource;

test('an index at 2^53, where adding 1 changes nothing, ends', () => {
  assert.equal(evaluateExpression('sum(k, 2^53, 2^53, 1)'), 1);
  const program = new FigureProgram(
    figure({
      views: [
        {
          type: 'diagram',
          extent: { x: [0, 1], y: [0, 1] },
          marks: [{ type: 'line', x: 0, repeat: { index: 'i', from: '2^53', to: '2^53' } }],
        },
      ],
    }),
  );
  let copies = 0;
  program.copies(program.views[0]!.marks[0]!, () => copies++);
  assert.equal(copies, 1);
});

test('the work of one drawing is bounded, and the bound ends with it', () => {
  const program = new FigureProgram(figure({ observations: [] }));
  const { evaluate } = program.expression('sum(k, 1, 10000, k)', 'number');
  let done = 0;
  const work = () => {
    for (let n = 0; n < 5000; n++, done++) evaluate();
  };
  assert.throws(() => program.machine.within(DRAWING_OPERATIONS, work), WorkLimit);
  assert.ok(done > 100 && done < 5000, `${done}`);
  assert.equal(evaluate(), 50005000);
});

test('deeply nested YAML is a refusal by policy, not a fault of the source', async () => {
  const question = (depth: number) =>
    fence(
      'question',
      `{id: q, type: true_false, prompt: P, answer: true, extensions: {org.example.x: {required: false, data: ${'['.repeat(depth)}${']'.repeat(depth)}}}}`,
    );
  assert.deepEqual(await codes(question(40)), []);
  for (const depth of [100, 1000, 20000])
    assert.deepEqual(await codes(question(depth)), ['MCF_SECURITY_POLICY_REJECTED']);
});

test('a steps check without an ID and with a number as its prompt', async () => {
  assert.deepEqual(
    new Set(
      await codes(
        fence(
          'steps',
          '{id: s, title: T, steps: [{id: a, content: C, check: {type: numeric, prompt: 5, answer: 1}}]}',
        ),
      ),
    ),
    new Set(['MCF_QUESTION_FIELDS_INVALID']),
  );
});

test('an optional extension that nobody knows leaves figures and steps in the lesson', async () => {
  const extension = 'extensions: {org.example.x: {required: false, data: 1}}';
  const root = await lesson(
    fence(
      'figure',
      `{id: f, description: D, ${extension}, views: [{type: table, columns: [{label: c, expression: 1}], repeat: {index: i, from: 1, to: 1}}]}`,
    ) + fence('steps', `{id: s, title: T, ${extension}, steps: [{id: a, content: C}]}`),
  );
  const result = await validatePackage(root);
  assert.equal(result.valid, true);
  assert.deepEqual(
    (result.package as any).lesson.activities[0].blocks.map((block: any) => block.kind),
    ['figure', 'steps'],
  );
});

test('a missing image in rich content of a question hides its expressions', async () => {
  assert.deepEqual(
    await codes(
      fence('question', '{id: q, type: expression, prompt: "![a](none.png)", answer: "nope("}'),
    ),
    ['MCF_FILE_MISSING'],
  );
});

test('1.1 output: open fences, code that looks like MCF, and lost extensions', async () => {
  const root = await lesson(
    [
      '- item\n\n  ~~~mcf-question\n  id: x\n  ~~~\n',
      '```mcf-other\ncode\n```\n',
      fence(
        'question',
        '{id: q, type: code, language: c, prompt: "Read:\\n\\n```text\\nopen", solution: " ", tests: [{input: "", expected: " a"}]}',
      ),
      fence(
        'steps',
        '{id: s, title: T, extensions: {org.example.one: {required: false, data: 1}}, steps: [{id: a, content: "::::\\n\\n:::\\n\\n~~~\\n:::"}]}',
      ),
    ].join('\n'),
  );
  const { files, report } = await downlevel(root);
  const text = new TextDecoder().decode(files.get('lesson.mcf')!);
  assert.match(text, /^ {2}~~~text$/m);
  assert.match(text, /^```text\ncode\n```$/m);
  assert.match(text, /\n&#58;::\n\n~~~\n:::\n~~~\n/);
  assert.match(report.at(-1)!.lost, /org\.example\.one/);
  const output = path.join(root, 'out');
  await writePackage(files, output);
  const result = await validatePackage(output, { expectedVersion: '1.1' });
  assert.deepEqual(
    result.diagnostics.filter((item) => item.severity === 'error'),
    [],
  );
  const question = (result.package as any).lesson.activities[0].questions[0];
  assert.equal(
    question.prompt,
    'Read:\n\n```text\nopen\n```\n\n*Language:* c\n\n*Tests:*\n\n- input (empty); expected `  a `',
  );
  assert.equal(question.explanation, undefined);
});

test('one code for every independent fault of a question', async () => {
  const cases: Array<[string, string[]]> = [
    // Only the ID of the question itself has a code of its own.
    [
      '{id: q, type: multiple_choice, prompt: P, options: [{id: A 1, text: a}, {id: b, text: b}], answer: b}',
      ['MCF_QUESTION_FIELDS_INVALID'],
    ],
    // A wrong ID hides no other fault of shape.
    [
      '{id: Q 1, type: matrix, prompt: P, answer: [[1, 2], [3]]}',
      ['MCF_ID_INVALID', 'MCF_QUESTION_FIELDS_INVALID'],
    ],
    // The answer cannot be right while an item repeats.
    [
      '{id: q, type: ordering, prompt: P, items: [{id: a, text: a}, {id: b, text: b}, {id: a, text: c}], answer: [b, a]}',
      ['MCF_QUESTION_DUPLICATE_ITEM_ID'],
    ],
  ];
  for (const [text, expected] of cases)
    assert.deepEqual((await codes(fence('question', text))).sort(), expected, text);
});
