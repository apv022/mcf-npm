import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compile,
  echo,
  echoText,
  evaluateExpression,
  ExpressionError,
  isName,
  parseExpression,
  scopeFrom,
} from '../../src/interactive/expression.js';
import { LIMITS } from '../../src/interactive/limits.js';
import { agree, conformance } from './spec.js';

const cases = conformance('expression-cases.json');
const datasets = (list: any[] = []) => list.map((data) => ({ ...data }));

for (const group of ['authored', 'context', 'limits', 'learner'])
  test(`conformance: ${group} expressions`, () => {
    assert.ok(cases[group].length);
    for (const item of cases[group]) {
      const run = () =>
        evaluateExpression(item.source, {
          values: item.values,
          definitions: item.definitions,
          datasets: datasets(item.datasets),
          learner: group === 'learner',
        });
      if (item.invalid || item.limit) {
        assert.throws(
          run,
          (error) =>
            error instanceof ExpressionError &&
            error.code === (item.limit ? 'MCF_FIGURE_LIMIT_EXCEEDED' : 'MCF_EXPRESSION_INVALID') &&
            error.start <= error.end &&
            error.end <= item.source.length,
          item.id,
        );
        continue;
      }
      const value = run();
      if (item.expected === 'undefined') assert.equal(value, null, item.id);
      else if (typeof item.expected === 'boolean') assert.equal(value, item.expected, item.id);
      else assert.ok(agree(value, item.expected), `${item.id}: ${value} for ${item.expected}`);
    }
  });

test('canonical limits', () => {
  assert.deepEqual({ ...LIMITS }, conformance('limits.yaml'));
});

test('long chains keep order and rounding', () => {
  assert.equal(evaluateExpression('1 - 2 + 3 - 4 + 5 - 6'), -3);
  assert.equal(evaluateExpression('64/2/2*3/4/2'), 6);
  assert.equal(evaluateExpression('0.1 + 0.2 + 0.3 + 0.4 + 0.5'), 0.1 + 0.2 + 0.3 + 0.4 + 0.5);
  assert.equal(evaluateExpression('1 + 1/0 + 2 + 3 + 4 + 5'), null);
});

test('names', () => {
  assert.ok(isName('x_0') && isName('a'.repeat(32)));
  for (const bad of ['e', 'sum', 'log2', '_x', '2x', 'a-b', 'a'.repeat(33), '', 3])
    assert.equal(isName(bad), false, String(bad));
  for (const name of ['constructor', '__proto__', 'hasOwnProperty', 'valueOf'])
    assert.throws(() => evaluateExpression(name), ExpressionError);
});

test('a local name hides a function and a dataset', () => {
  const context = {
    definitions: [{ id: 'f', arguments: ['x'], expression: 'x' }],
    datasets: [{ id: 'd', columns: ['v'], rows: [[1]] }],
  };
  assert.equal(evaluateExpression('sum(f, 1, 3, f)', context), 6);
  assert.throws(() => evaluateExpression('sum(f, 1, 3, f(1))', context), ExpressionError);
  assert.throws(() => evaluateExpression('sum(d, 1, 3, count(d))', context), ExpressionError);
});

test('the budget of one evaluation', () => {
  const inside = 'sum(i, 1, 100, sum(j, 1, 3000, i*j))'; // 900,000 operations
  assert.equal(typeof evaluateExpression(inside), 'number');
  const scope = scopeFrom();
  const outside = compile('sum(i, 1, 10000, sum(j, 1, 10000, i*j))', scope);
  assert.ok(Number.isNaN(outside.evaluate()));
  assert.equal(scope.machine.limit, 'operations');
  assert.ok(scope.machine.total < 4_000_000);
  // Afterwards the machine is as good as new.
  assert.equal(compile('1 + 1', scope).evaluate(), 2);
  // A value definition is an evaluation of its own.
  assert.equal(
    typeof evaluateExpression('sum(k, 1, 5, big)', {
      definitions: [{ id: 'big', expression: inside }],
    }),
    'number',
  );
});

test('deep nesting of definitions does not overflow the stack', () => {
  const definitions = [{ id: 'f0', arguments: ['x'], expression: `x${' + 1'.repeat(249)}` }];
  for (let k = 1; k < 64; k++)
    definitions.push({
      id: `f${k}`,
      arguments: ['x'],
      expression: `f${k - 1}(x)${' + 1'.repeat(248)}`,
    });
  const value = evaluateExpression('f63(0)', { definitions });
  assert.equal(value, 249 + 63 * 248);
});

test('messages for learners name the likely mistake', () => {
  const reason = (source: string) => {
    try {
      evaluateExpression(source, { values: { x: 1, y: 1 }, learner: true });
    } catch (error) {
      assert.ok(error instanceof ExpressionError);
      return [error.reason, source.slice(error.start, error.end)];
    }
    return null;
  };
  assert.deepEqual(reason('2xy'), ['joined-names', 'xy']);
  assert.deepEqual(reason('sin x'), ['function-without-call', 'sin']);
  assert.deepEqual(reason('3 − 2,5'), ['comma', ',']);
  assert.deepEqual(reason('y = 2x'), ['character', '=']);
  assert.deepEqual(reason('x**2'), ['double-star', '**']);
  assert.deepEqual(reason('2(x + 1'), ['unclosed', '']);
  assert.deepEqual(reason('log(x)'), ['log', 'log']);
  assert.deepEqual(reason('ππ q'), ['unknown-name', 'q']);
  assert.deepEqual(reason('x²'), ['character', '²']);
});

test('the echo shows how a response was read', () => {
  const read = (source: string) => echoText(echo(parseExpression(source, true).root));
  for (const [source, expected] of [
    ['1/2x', '(1/2)·x'],
    ['1/(2x)', '1/(2·x)'],
    ['2x^2', '2·x^2'],
    ['-x^2', '−x^2'],
    ['(-x)^2', '(−x)^2'],
    ['e^2x', 'e^2·x'],
    ['e^(2x)', 'e^(2·x)'],
    ['x - (y - 1)', 'x − (y − 1)'],
    ['x - y - 1', 'x − y − 1'],
    ['a/b/c', '(a/b)/c'],
    ['a/(b/c)', 'a/(b/c)'],
    ['x*-1', 'x·(−1)'],
    ['2sin(πx)', '2·sin(π·x)'],
    ['2^3^2', '2^(3^2)'],
  ] as const)
    assert.equal(read(source), expected, source);
});
