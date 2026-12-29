import assert from 'node:assert/strict';
import test from 'node:test';
import {
  completion,
  earnedPoints,
  evaluateQuestion,
  responseComplete,
} from '../src/reader/questions.js';
import type { QuestionDefinition } from '../src/reader/types.js';

const question = (type: string, answer: unknown, tolerance?: number) => ({
  id: 'q',
  type,
  ...(type.startsWith('multiple') ? { options: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] } : {}),
  answer,
  tolerance,
  points: 1,
  required: true,
});
test('choice and boolean answer semantics are exact', () => {
  assert.equal(evaluateQuestion(question('multiple_choice', 'a'), 'a'), true);
  assert.equal(evaluateQuestion(question('multiple_select', ['a', 'b']), ['b', 'a']), true);
  assert.equal(evaluateQuestion(question('true_false', false), 'false'), true);
});
test('numeric uses absolute tolerance', () => {
  assert.equal(evaluateQuestion(question('numeric', 10, 0.1), '10.1'), true);
  assert.equal(evaluateQuestion(question('numeric', 10, 0.1), '10.11'), false);
});
test('short answers trim and compare case-insensitively', () => {
  assert.equal(evaluateQuestion(question('short_answer', 'MCF'), '  mcf '), true);
});
test('practice completion requires correctness, assessment response completion does not', () => {
  assert.equal(completion(question('multiple_choice', 'a'), 'b', true).complete, false);
  assert.equal(completion(question('multiple_choice', 'a'), 'b', false).complete, true);
});
test('blank and partially filled matching responses are not answered', () => {
  const matching: QuestionDefinition = {
    ...question('matching', { p1: 'r2', p2: 'r1' }),
    premises: [{ id: 'p1' }, { id: 'p2' }],
    responses: [{ id: 'r1' }, { id: 'r2' }],
    reuse_responses: false,
  };
  assert.equal(responseComplete(matching, { p1: '', p2: '' }), false);
  assert.equal(responseComplete(matching, { p1: 'r2', p2: '' }), false);
  assert.equal(responseComplete(matching, { p1: 'r2', p2: 'r2' }), false);
  assert.equal(responseComplete(matching, { p1: 'r2', p2: 'r1' }), true);
});
test('ordering completeness requires one exact permutation without duplicates', () => {
  const ordering: QuestionDefinition = {
    ...question('ordering', ['third', 'first', 'second']),
    items: [{ id: 'first' }, { id: 'second' }, { id: 'third' }],
    scoring: 'partial',
  };
  assert.equal(responseComplete(ordering, ['third', 'first']), false);
  assert.equal(responseComplete(ordering, ['third', 'first', 'first']), false);
  assert.equal(responseComplete(ordering, ['third', 'first', 'second']), true);
  assert.equal(earnedPoints(ordering, ['third', 'second', 'first']), 1 / 3);
});
test('malformed numeric input is unanswered rather than NaN-scored', () => {
  const numeric = question('numeric', 10, 0.1);
  assert.equal(responseComplete(numeric, ''), false);
  assert.equal(responseComplete(numeric, '10oops'), false);
  assert.equal(evaluateQuestion(numeric, '10oops'), false);
});
