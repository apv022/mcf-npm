/** Responses to every question type and their results (Section 32 of MCF 1.2-rc.1). */
import {
  compile,
  ExpressionError,
  parseExpression,
  scopeFrom,
  type Compiled,
} from './interactive/expression.js';
import { acceptsValue, FigureProgram } from './interactive/model.js';
import type { FigureSource } from './interactive/types.js';
import type { ExpressionVariable, Figure, Question, Tolerance } from './model.js';
import {
  completed,
  evaluateBasic,
  invalid,
  isBlank,
  matchingCase,
  scored,
  share,
  unanswered,
  withinTolerance,
  type ResponseResult,
} from './scoring.js';

export type { ResponseResult, ResponseStatus } from './scoring.js';
export type EvaluatedQuestion = Omit<Question, 'points' | 'required'>;
export interface EvaluateOptions {
  /** The figure that a `manipulative` question names. */
  figure?: Figure | FigureSource;
  /** Rows of the figure's datasets that have a `source`, by dataset name. */
  rows?: Readonly<Record<string, readonly (readonly (number | null)[])[]>>;
}

/** `expression` and `matrix` answers are computed, so equality is not exact by default. */
export const COMPUTED_TOLERANCE: Tolerance = { absolute: 1e-9, relative: 1e-6 };

// ------------------------------------------------------------------------- expressions

const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19];
/** The values of the variables at the candidate points of Section 32.4. */
export function candidatePoints(variables: readonly ExpressionVariable[]): number[][] {
  if (!variables.length) return [[]];
  return Array.from({ length: 32 }, (_, index) =>
    variables.map(({ minimum, maximum, integer }, j) => {
      const m = 0.5 + (index + 1) * Math.sqrt(PRIMES[j]!);
      const u = m - Math.floor(m);
      return integer
        ? minimum + Math.floor((maximum - minimum + 1) * u)
        : minimum + (maximum - minimum) * u;
    }),
  );
}

/** The values of an expression at the candidate points; NaN where it is undefined. */
export function sample(
  question: EvaluatedQuestion,
  source: string | number,
  learner: boolean,
): number[] {
  const variables = question.variables ?? [];
  const scope = scopeFrom();
  const { slots } = scope.machine;
  const own = variables.map((variable) => scope.variable(variable.id));
  if (learner && question.equivalence === 'constant' && !variables.some(({ id }) => id === 'C'))
    slots[scope.variable('C')] = 0;
  const compiled: Compiled = compile(
    typeof source === 'string' ? parseExpression(source, learner) : source,
    scope,
    'number',
  );
  return candidatePoints(variables).map((point) => {
    point.forEach((value, j) => (slots[own[j]!] = value));
    return compiled.evaluate();
  });
}

/** Compare sampled values of a response with those of an answer (Section 32.4). */
export function equivalent(
  response: readonly number[],
  answer: readonly number[],
  constant: boolean,
  tolerance: Tolerance | undefined,
): boolean {
  const usable = [...answer.keys()].filter((index) => Number.isFinite(answer[index]));
  if (!usable.length) return false;
  const shift = constant ? response[usable[0]!]! - answer[usable[0]!]! : 0;
  return usable.every((index) =>
    withinTolerance(
      constant ? response[index]! - shift : response[index]!,
      answer[index]!,
      tolerance ?? COMPUTED_TOLERANCE,
    ),
  );
}

function evaluateExpressionQuestion(question: EvaluatedQuestion, response: string) {
  const values = sample(question, response, true);
  const constant = question.equivalence === 'constant';
  const correct = (answer: unknown, tolerance: Tolerance | undefined) =>
    equivalent(values, sample(question, answer as string | number, false), constant, tolerance);
  return matchingCase(
    question,
    scored(Number(correct(question.answer, question.tolerance))),
    correct,
  );
}

// ------------------------------------------------------------------------------ matrix

/** The value of a matrix entry; NaN when it is undefined. Throws `ExpressionError`. */
export function entryValue(entry: string | number, learner: boolean): number {
  if (typeof entry === 'number') return entry;
  return compile(parseExpression(entry, learner), scopeFrom(), 'number').evaluate();
}
type Entry = string | number;

/** How many entries of a matrix response match an answer; `values` holds null for no entry. */
export function matchingEntries(
  values: ReadonlyArray<ReadonlyArray<number | null>>,
  answer: ReadonlyArray<ReadonlyArray<Entry>>,
  tolerance: Tolerance | undefined,
): number {
  let count = 0;
  answer.forEach((row, r) =>
    row.forEach((entry, c) => {
      const value = values[r]![c]!;
      const expected = entryValue(entry, false);
      if (value !== null && withinTolerance(value, expected, tolerance ?? COMPUTED_TOLERANCE))
        count++;
    }),
  );
  return count;
}
function evaluateMatrix(question: EvaluatedQuestion, response: unknown): ResponseResult {
  const answer = question.answer as Entry[][];
  const total = answer.length * answer[0]!.length;
  if (
    !Array.isArray(response) ||
    response.length !== answer.length ||
    response.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== answer[0]!.length ||
        row.some(
          (entry) =>
            entry !== null &&
            typeof entry !== 'string' &&
            !(typeof entry === 'number' && Number.isFinite(entry)),
        ),
    )
  )
    return invalid(`Fill in ${answer.length} rows of ${answer[0]!.length} numbers.`);
  if (response.every((row) => row.every((entry: unknown) => entry === null))) return unanswered();
  const values: Array<Array<number | null>> = response.map((row: Array<Entry | null>) =>
    row.map((entry) => (entry === null ? null : entryValue(entry, true))),
  );
  return matchingCase(
    question,
    scored(share(question, matchingEntries(values, answer, question.tolerance), total)),
    (other, tolerance) => matchingEntries(values, other as Entry[][], tolerance) === total,
  );
}

// ------------------------------------------------------------------------ manipulative

/** Which checks hold for parameter values, in the end state of the figure (Section 14.12). */
export function checksHold(
  question: EvaluatedQuestion,
  program: FigureProgram,
  values: Readonly<Record<string, number | boolean>>,
): boolean[] {
  program.reset();
  program.setParameters(values);
  program.setCursor(Infinity);
  return question.checks!.map(
    (check) => program.expression(check.expression, 'boolean').evaluate() !== 0,
  );
}
function evaluateManipulative(
  question: EvaluatedQuestion,
  response: unknown,
  options: EvaluateOptions,
): ResponseResult {
  if (!options.figure) throw new Error(`Question "${question.id}" needs its figure.`);
  if (typeof response !== 'object' || Array.isArray(response))
    return invalid('Set the controls of the figure.');
  const figure = options.figure as FigureSource;
  const values = response as Record<string, number | boolean>;
  for (const [name, value] of Object.entries(values)) {
    const parameter = figure.parameters?.find((item) => item.id === name);
    if (!parameter) return invalid(`The figure has no control "${name}".`);
    if (!acceptsValue(parameter, value)) return invalid(`"${name}" cannot have this value.`);
  }
  const program = new FigureProgram(figure, options.rows ? { rows: options.rows } : {});
  const held = checksHold(question, program, values);
  const checks = question.checks!;
  const weight = (list: typeof checks) => list.reduce((sum, item) => sum + (item.weight ?? 1), 0);
  const fraction =
    question.scoring === 'partial'
      ? held.every(Boolean)
        ? 1
        : weight(checks.filter((_, index) => held[index])) / weight(checks)
      : Number(held.every(Boolean));
  return scored(
    fraction,
    checks.flatMap((check, index) => (!held[index] && check.feedback ? [check.feedback] : [])),
  );
}

// ------------------------------------------------------------------- observation, code

function evaluateObservation(question: EvaluatedQuestion, response: unknown): ResponseResult {
  const columns = question.columns!;
  if (
    !Array.isArray(response) ||
    response.some(
      (row) =>
        typeof row !== 'object' ||
        row === null ||
        Array.isArray(row) ||
        Object.entries(row).some(
          ([name, value]) =>
            !columns.some((column) => column.id === name) ||
            !(value === null || ['number', 'string'].includes(typeof value)),
        ),
    )
  )
    return invalid('Record rows with the columns of the table.');
  if (!response.length) return unanswered();
  const complete = response.filter((row: Record<string, unknown>) =>
    columns.every(({ id, type }) => {
      const value = Object.hasOwn(row, id) ? row[id] : null;
      return type === 'text'
        ? typeof value === 'string' && !isBlank(value)
        : typeof value === 'number' && Number.isFinite(value);
    }),
  );
  return completed(complete.length >= (question.minimum_rows ?? 1));
}
const withoutEnd = (text: string) => text.replace(/\p{White_Space}+$/u, '');

function evaluateCode(question: EvaluatedQuestion, response: unknown): ResponseResult {
  if (typeof response !== 'string') return invalid('Enter the program text.');
  if (isBlank(response)) return unanswered();
  return question.evaluation === 'completion'
    ? completed(withoutEnd(response) !== withoutEnd(question.starter ?? ''))
    : { status: 'pending', fraction: null, feedback: [] };
}

/**
 * Evaluate a response. Never throws for a response of any shape; a valid question and, for
 * `manipulative`, its valid figure are expected.
 */
export function evaluateResponse(
  question: EvaluatedQuestion,
  response: unknown,
  options: EvaluateOptions = {},
): ResponseResult {
  const basic = evaluateBasic(question, response);
  if (basic) return basic;
  if (response === null || response === undefined) return unanswered();
  try {
    switch (question.type) {
      case 'expression':
        if (typeof response !== 'string') return invalid('Enter an expression.');
        return isBlank(response) ? unanswered() : evaluateExpressionQuestion(question, response);
      case 'matrix':
        return evaluateMatrix(question, response);
      case 'manipulative':
        return evaluateManipulative(question, response, options);
      case 'observation':
        return evaluateObservation(question, response);
      case 'code':
        return evaluateCode(question, response);
    }
  } catch (error) {
    if (error instanceof ExpressionError) return invalid(error.message);
    throw error;
  }
  throw new Error(`Unknown question type "${question.type}".`);
}
