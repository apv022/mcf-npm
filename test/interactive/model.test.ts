import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { labelText, parseLabel } from '../../src/interactive/label.js';
import {
  acceptsValue,
  DatasetError,
  featuresOf,
  FigureProgram,
  gridSteps,
  isSettable,
  nearestSettable,
  parseCsv,
  stepValue,
  valueOf,
  type CompiledMark,
  type FieldValue,
} from '../../src/interactive/model.js';
import type { FigureSource, ParameterSource } from '../../src/interactive/types.js';
import { agree, conformance, specFile } from './spec.js';

test('conformance: model runs', () => {
  const { cases } = conformance('model-cases.json');
  for (const item of cases) {
    const program = new FigureProgram(item.figure);
    assert.deepEqual(program.problems, [], item.id);
    program.setParameters(item.parameters ?? {});
    const run = program.run!;
    assert.equal(run.status, item.status, item.id);
    assert.equal(run.points, item.points, item.id);
    for (const { n, values } of item.samples) {
      const actual = [n * run.step, ...run.states.slice(n * run.width, (n + 1) * run.width)];
      assert.equal(actual.length, values.length);
      actual.forEach((value, k) =>
        assert.ok(
          agree(value, values[k], 1e-9, 1e-7),
          `${item.id} at ${n}: ${value}, ${values[k]}`,
        ),
      );
    }
  }
});

const same = (actual: unknown, expected: unknown, message: string) => {
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), message);
    assert.equal(actual.length, expected.length, message);
    expected.forEach((part, k) => same(actual[k], part, message));
  } else if (expected === null) assert.ok(Number.isNaN(actual), `${message}: ${actual}`);
  else assert.ok(agree(actual, expected as number), `${message}: ${actual} for ${expected}`);
};
/** The evaluated fields of one existing copy, as the conformance cases write them. */
function fieldsOf(program: FigureProgram, mark: CompiledMark, samples: any[] = []) {
  const result: Record<string, FieldValue> = {};
  if (mark.value) result.value = mark.value();
  const { type } = mark.source;
  const points: (() => void)[] =
    type === 'data'
      ? mark.data!.rows.map((row) => () => program.bind(mark, row))
      : type === 'trajectory'
        ? Array.from({ length: program.cursor + 1 }, (_, n) => () => program.seek(n))
        : samples.map((sample) => () => program.bind(mark, Object.values(sample)));
  const inner = mark.slots.length || type === 'trajectory';
  for (const [name, field] of Object.entries(mark.fields))
    if (inner && name !== 'domain') {
      result[name] = points.map((move) => {
        move();
        return valueOf(field);
      });
      program.seek(program.cursor);
    } else result[name] = valueOf(field);
  return result;
}

test('conformance: marks', () => {
  const { cases } = conformance('mark-cases.yaml');
  for (const item of cases) {
    const program = new FigureProgram(item.figure);
    assert.deepEqual(program.problems, [], item.id);
    program.setParameters(item.parameters ?? {});
    if (item.cursor !== undefined) program.setCursor(item.cursor);
    const mark = program.views[0]!.marks[item.mark]!;
    const copies: Record<string, unknown>[] = [];
    program.copies(mark, (index) =>
      copies.push({ index, ...fieldsOf(program, mark, item.samples) }),
    );
    assert.equal(copies.length, item.expect.length, item.id);
    item.expect.forEach((expected: Record<string, unknown>, k: number) => {
      for (const [name, value] of Object.entries(expected))
        same(copies[k]![name], value, `${item.id}, copy ${k}, ${name}`);
    });
  }
});

test('conformance: label text', () => {
  const { labels } = conformance('text-cases.yaml');
  for (const item of labels)
    assert.deepEqual(
      parseLabel(item.source).map(({ script, text }) => [script, text]),
      item.runs,
      item.id,
    );
  assert.equal(labelText('v_{max}^2'), 'vmax2');
});

test('conformance: expression, reference, and evaluation faults of figures', () => {
  const stages = new Set([
    'MCF_EXPRESSION_INVALID',
    'MCF_FIGURE_REFERENCE_UNRESOLVED',
    'MCF_FIGURE_LIMIT_EXCEEDED',
    'MCF_MODEL_INVALID',
  ]);
  /** Cases that a check of shapes decides before a figure is compiled. */
  const shape =
    /^(faults-in-two|name-t-beside|too-many-steps|time-that|observation-of-a-(boolean|repeated)|tick-|model-(is-a|mixes|end|cursor|without)|state-named|edge-to|(parameters|definitions|datasets|dataset-columns|observations|choices|views|marks|table-columns|points|flow|timeline|circuit|states|time-steps)-)/;
  let checked = 0;
  for (const item of [
    ...conformance('figure-cases.yaml').cases,
    ...conformance('limit-cases.json').cases,
  ]) {
    const expected = item.valid ? [] : (item.expected ?? ['MCF_FIGURE_LIMIT_EXCEEDED']);
    if (!item.valid && (shape.test(item.id) || !stages.has(expected[0]))) continue;
    const program = new FigureProgram(item.figure);
    const codes = new Set(
      (program.problems.length ? program.problems : program.checkInitial()).map(({ code }) => code),
    );
    assert.deepEqual([...codes], expected, item.id);
    checked++;
  }
  assert.ok(checked >= 40, `${checked} cases`);
});

test('conformance: manipulative checks in the end state', () => {
  const { cases, figures } = conformance('evaluation-cases.yaml');
  let checked = 0;
  for (const { question, responses } of cases) {
    if (question.type !== 'manipulative') continue;
    for (const { response, result } of responses) {
      if (!['correct', 'incorrect', 'partial'].includes(result[0])) continue;
      const program = new FigureProgram(figures.find(({ id }: any) => id === question.figure));
      program.setParameters(response);
      program.setCursor(Infinity);
      const passed = question.checks.filter(
        ({ expression }: any) => program.expression(expression, 'boolean').evaluate() === 1,
      );
      if (result[0] === 'correct') assert.equal(passed.length, question.checks.length);
      else assert.ok(passed.length < question.checks.length);
      checked++;
    }
  }
  assert.ok(checked > 0);
});

test('settable values', () => {
  const p: ParameterSource = {
    id: 'p',
    label: 'p',
    value: 0.35,
    minimum: 0,
    maximum: 1,
    step: 0.3,
  };
  // 0, 0.3, 0.35, 0.6, 0.9, 1
  assert.equal(nearestSettable(p, 0.34), 0.35);
  assert.equal(nearestSettable(p, 0.32), 0.3);
  assert.equal(nearestSettable(p, 0.94), 0.8999999999999999);
  assert.equal(nearestSettable(p, 7), 1);
  assert.equal(nearestSettable(p, -7), 0);
  const whole: ParameterSource = {
    id: 'n',
    label: 'n',
    value: 1,
    minimum: 0,
    maximum: 10,
    step: 1,
  };
  assert.equal(nearestSettable(whole, 4.5), 4);
  const values = [0];
  for (;;) {
    const next = stepValue(p, values.at(-1)!, 1);
    if (next === values.at(-1)) break;
    values.push(next);
  }
  assert.deepEqual(values, [0, 0.3, 0.35, 0.6, 0.8999999999999999, 1]);
  assert.equal(stepValue(p, 1, -1), 0.8999999999999999);
  assert.equal(stepValue(p, 0, -1), 0);
  assert.ok(isSettable(p, 0.9) && isSettable(p, 1) && !isSettable(p, 0.5));
  const tenths: ParameterSource = {
    id: 'q',
    label: 'q',
    value: 0,
    minimum: 0,
    maximum: 0.3,
    step: 0.1,
  };
  assert.equal(stepValue(tenths, 0.2, 1), 0.3);
  assert.equal(acceptsValue(tenths, true), false);
});

test('CSV profile', () => {
  assert.deepEqual(parseCsv(' a , b,note\r\n1, +2.5 ,x y\r\n\t-3e2,,\r\n\r\n', ['b', 'a']), [
    [2.5, 1],
    [null, -300],
  ]);
  for (const bad of [
    '',
    'a,a\n1,2',
    'c\n1',
    'a\n"1"',
    'a\n1,2',
    'a\none',
    'a\n0x1',
    '\ufeffa\n1',
    'a\n1e999',
  ])
    assert.throws(() => parseCsv(bad, ['a']), DatasetError, JSON.stringify(bad));
});

test('time grid', () => {
  assert.equal(gridSteps({ end: 0.7, step: 0.1 }), 7);
  assert.equal(gridSteps({ end: 1, step: 0.3 }), null);
  assert.equal(gridSteps({ end: 1, step: 3 }), null);
});

test('the cursor keeps its number while the run is shorter', () => {
  const figure: FigureSource = {
    id: 'f',
    description: 'd',
    parameters: [{ id: 'q', label: 'q', value: 100, minimum: 0, maximum: 100 }],
    model: {
      time: { end: 10, step: 1, cursor: 8 },
      state: [{ id: 's', initial: 0, next: 's + 1' }],
      stop: 's >= q',
    },
    views: [],
  };
  const program = new FigureProgram(figure);
  assert.equal(program.cursor, 8);
  program.setParameters({ q: 3 });
  assert.equal(program.cursor, 3);
  program.setParameters({ q: 100 });
  assert.equal(program.cursor, 8);
});

test('every figure of the showcase compiles and starts without faults', () => {
  const root = specFile('courses/interactive-showcase');
  let figures = 0;
  for (const file of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.mcf')) continue;
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const [, body] of text.matchAll(/^```mcf-figure\n(.*?)^```$/gms)) {
      const figure = parse(body!) as FigureSource;
      const rows = Object.fromEntries(
        (figure.datasets ?? [])
          .filter(({ source }) => source)
          .map(({ id, source, columns }) => [
            id,
            parseCsv(fs.readFileSync(path.join(root, source!), 'utf8'), columns),
          ]),
      );
      const program = new FigureProgram(figure, { rows });
      assert.deepEqual(program.problems, [], figure.id);
      assert.deepEqual(program.checkInitial(), [], figure.id);
      figures++;
    }
  }
  assert.equal(figures, 21);
});

test('features', () => {
  assert.deepEqual(
    featuresOf({
      questions: [{ type: 'numeric', feedback_cases: [] }, { type: 'code' }],
      figures: [
        {
          id: 'f',
          description: 'd',
          datasets: [],
          views: [{ type: 'flow', nodes: [], edges: [] }],
        },
      ],
      steps: [{}],
    }),
    {
      question_types: ['code', 'numeric'],
      features: ['feedback_cases', 'figure', 'figure.data', 'figure.flow', 'steps'],
    },
  );
});
