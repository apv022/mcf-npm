import type { Question } from '../model.js';
import { evaluateBasic, readNumber, type ResponseResult } from '../scoring.js';
import { evaluateEssay } from './essays.js';
import type { QuestionDefinition } from './types.js';

/** Evaluates the question types that need the 1.2 runtime; undefined without it. */
export type Evaluate = (question: Question, response: unknown) => ResponseResult;
const asQuestion = (question: QuestionDefinition) => question as unknown as Question;

/** Parse a learner number without accepting JavaScript's permissive coercions. */
export function numericResponse(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const number = typeof value === 'string' ? readNumber(value) : undefined;
  return number && number.unit === undefined ? number.value : undefined;
}

/**
 * The response value of Section 32.1 of MCF 1.2 for what the controls of a question hold:
 * they give strings, and an empty string where nothing was chosen or typed.
 */
export function responseValue(question: QuestionDefinition, value: unknown): unknown {
  if (value === undefined || value === null || value === '') return null;
  switch (question.type) {
    case 'true_false':
      return value === 'true' ? true : value === 'false' ? false : value;
    case 'numeric': {
      if (typeof value !== 'string') return value;
      if (!value.trim()) return null;
      const number = readNumber(value);
      // Other text after the number is a unit only where the question has one.
      return number && (number.unit === undefined || question.unit !== undefined) ? number : value;
    }
    case 'matching':
      return typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value as object).filter(([, id]) => id !== ''))
        : value;
    default:
      return value;
  }
}

export function evaluate(
  question: QuestionDefinition,
  value: unknown,
  extra?: Evaluate,
): ResponseResult {
  const response = responseValue(question, value);
  return (
    evaluateBasic(asQuestion(question), response) ??
    extra?.(asQuestion(question), response) ?? {
      status: response === null ? 'unanswered' : 'pending',
      fraction: null,
      feedback: [],
    }
  );
}

/**
 * The one source of truth for "answered". A matching or ordering response must place every
 * item; partial ones are scored but are not yet an answer.
 */
export function responseComplete(
  question: QuestionDefinition,
  value: unknown,
  extra?: Evaluate,
): boolean {
  const { status } = evaluate(question, value, extra);
  if (status === 'unanswered' || status === 'invalid') return false;
  if (question.type === 'matching')
    return (question.premises ?? []).every((item) => !!(value as Record<string, unknown>)[item.id]);
  if (question.type === 'ordering')
    return (value as unknown[]).length === (question.items ?? []).length;
  return true;
}

/** @deprecated Call responseComplete with the question definition. */
export function hasResponse(value: unknown): boolean {
  return value !== null && value !== undefined && String(value).trim().length > 0;
}
/** Whether a response is right; null for a type without a right answer. */
export function evaluateQuestion(
  question: QuestionDefinition,
  response: unknown,
  extra?: Evaluate,
): boolean | null {
  if (question.type === 'essay' || question.type === 'open_response')
    return responseComplete(question, response) ? null : false;
  const { status, fraction } = evaluate(question, response, extra);
  if (status === 'unanswered' || status === 'invalid') return false;
  return fraction === null ? null : fraction === 1;
}
export function earnedPoints(
  question: QuestionDefinition,
  response: unknown,
  extra?: Evaluate,
): number {
  return (evaluate(question, response, extra).fraction ?? 0) * question.points;
}

export function responseFrom(element: HTMLElement): unknown {
  const { type } = element.dataset;
  const inputs = [
    ...element.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      '.responses input, .responses textarea',
    ),
  ];
  if (type === 'matching')
    return Object.fromEntries(
      [...element.querySelectorAll<HTMLSelectElement>('select[data-premise]')].map((select) => [
        select.dataset.premise!,
        select.value,
      ]),
    );
  if (type === 'ordering')
    return [...element.querySelectorAll<HTMLElement>('[data-ordering-item]')].map(
      (item) => item.dataset.orderingItem!,
    );
  if (type === 'multiple_select')
    return inputs
      .filter((input) => input instanceof HTMLInputElement && input.checked)
      .map((input) => input.value);
  if (type === 'multiple_choice' || type === 'true_false')
    return inputs.find((input) => input instanceof HTMLInputElement && input.checked)?.value ?? '';
  return inputs[0]?.value ?? '';
}

export function completion(
  question: QuestionDefinition,
  response: unknown,
  requireCorrect: boolean,
  extra?: Evaluate,
): { complete: boolean; correct: boolean | null; feedback: string[] } {
  if (question.type === 'essay' || question.type === 'open_response') {
    const result = evaluateEssay(String(response ?? ''), question);
    return { complete: result.complete, correct: null, feedback: result.feedback };
  }
  const result = evaluate(question, response, extra);
  if (result.status === 'complete' || result.status === 'incomplete')
    return {
      complete: result.status === 'complete',
      correct: null,
      feedback: [
        result.status === 'complete'
          ? 'Response saved. Completion requirements met.'
          : question.type === 'observation'
            ? `Complete at least ${question.minimum_rows ?? 1} row(s) of the table.`
            : 'Change the starting program first.',
      ],
    };
  if (!responseComplete(question, response, extra))
    return {
      complete: false,
      correct: null,
      feedback: [
        result.message ??
          (result.status === 'unanswered'
            ? 'Add a response first.'
            : 'Complete the response first.'),
      ],
    };
  const correct = result.fraction === null ? null : result.fraction === 1;
  return { complete: requireCorrect ? correct === true : true, correct, feedback: [] };
}
