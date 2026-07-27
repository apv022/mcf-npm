import { evaluateEssay } from './essays.js';
import type { QuestionDefinition } from './types.js';

/** Parse a learner number without accepting JavaScript's permissive coercions. */
export function numericResponse(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || !value.trim()) return;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * The one source of truth for "answered". Structured question types must be
 * complete and internally valid; a non-empty object/array is not sufficient.
 */
export function responseComplete(question: QuestionDefinition, value: unknown): boolean {
  switch (question.type) {
    case 'multiple_choice':
    case 'true_false':
      return typeof value === 'string' && value.length > 0;
    case 'multiple_select':
      return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((id) => typeof id === 'string') &&
        new Set(value).size === value.length
      );
    case 'numeric':
      return numericResponse(value) !== undefined;
    case 'short_answer':
    case 'essay':
    case 'open_response':
      return typeof value === 'string' && value.trim().length > 0;
    case 'matching': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const actual = value as Record<string, unknown>;
      const ids = (question.premises ?? []).map((item) => item.id);
      const selected = ids.map((id) => actual[id]);
      return (
        ids.length > 0 &&
        selected.every((id) => typeof id === 'string' && id.length > 0) &&
        (question.reuse_responses || new Set(selected).size === selected.length)
      );
    }
    case 'ordering': {
      if (!Array.isArray(value)) return false;
      const expected = (question.items ?? []).map((item) => item.id);
      return (
        value.length === expected.length &&
        new Set(value).size === value.length &&
        value.every((id) => typeof id === 'string' && expected.includes(id))
      );
    }
    default:
      return value !== null && value !== undefined && String(value).trim().length > 0;
  }
}

/** @deprecated Call responseComplete with the question definition. */
export function hasResponse(value: unknown): boolean {
  return value !== null && value !== undefined && String(value).trim().length > 0;
}
export function evaluateQuestion(question: QuestionDefinition, response: unknown): boolean | null {
  if (!responseComplete(question, response)) return false;
  switch (question.type) {
    case 'multiple_select':
      return (
        JSON.stringify([...(response as string[])].sort()) ===
        JSON.stringify([...(question.answer as string[])].sort())
      );
    case 'true_false':
      return (response === 'true') === question.answer;
    case 'numeric': {
      const tolerance =
        typeof question.tolerance === 'number'
          ? { absolute: question.tolerance }
          : (question.tolerance ?? { absolute: 0 });
      const parsed = numericResponse(response)!;
      const difference = Math.abs(parsed - Number(question.answer));
      return (
        (tolerance.absolute !== undefined && difference <= tolerance.absolute) ||
        (tolerance.relative !== undefined &&
          difference <= tolerance.relative * Math.abs(Number(question.answer)))
      );
    }
    case 'short_answer':
      return (question.answers ?? [String(question.answer)]).some(
        (answer) =>
          normalizeAnswer(String(response), question) === normalizeAnswer(answer, question),
      );
    case 'essay':
    case 'open_response':
      return null;
    case 'matching': {
      const expected = question.answer as Record<string, string>;
      const actual = response as Record<string, string>;
      return Object.keys(expected).every((key) => actual?.[key] === expected[key]);
    }
    case 'ordering':
      return JSON.stringify(response) === JSON.stringify(question.answer);
    default:
      return response === question.answer;
  }
}
function normalizeAnswer(value: string, question: QuestionDefinition): string {
  const settings = question.normalization ?? {};
  if ((settings.unicode ?? 'NFC') !== 'none') value = value.normalize(settings.unicode ?? 'NFC');
  if (settings.trim ?? true) value = value.trim();
  if (settings.collapse_whitespace) value = value.replace(/\s+/gu, ' ');
  if (!(settings.case_sensitive ?? false)) value = value.toLocaleLowerCase();
  return value;
}
export function earnedPoints(question: QuestionDefinition, response: unknown): number {
  if (!responseComplete(question, response)) return 0;
  if (
    question.type === 'multiple_choice' &&
    question.options?.some((option) => option.weight !== undefined)
  )
    return (
      (question.options.find((option) => option.id === response)?.weight ?? 0) * question.points
    );
  if (question.scoring === 'partial' && question.type === 'multiple_select') {
    const selected = new Set(response as string[]);
    const correct = new Set(question.answer as string[]);
    const incorrectTotal = (question.options?.length ?? 0) - correct.size;
    const correctSelected = [...selected].filter((id) => correct.has(id)).length;
    const incorrectSelected = [...selected].filter((id) => !correct.has(id)).length;
    return (
      Math.max(
        0,
        correctSelected / correct.size - (incorrectTotal ? incorrectSelected / incorrectTotal : 0),
      ) * question.points
    );
  }
  if (question.scoring === 'partial' && question.type === 'matching') {
    const expected = question.answer as Record<string, string>;
    const actual = response as Record<string, string>;
    return (
      (Object.keys(expected).filter((key) => actual?.[key] === expected[key]).length /
        Object.keys(expected).length) *
      question.points
    );
  }
  if (question.scoring === 'partial' && question.type === 'ordering') {
    const expected = question.answer as string[];
    const actual = response as string[];
    return (
      (expected.filter((value, index) => actual?.[index] === value).length / expected.length) *
      question.points
    );
  }
  return evaluateQuestion(question, response) ? question.points : 0;
}
export function responseFrom(element: HTMLElement): unknown {
  if (element.dataset.type === 'matching')
    return Object.fromEntries(
      [...element.querySelectorAll<HTMLSelectElement>('select[data-premise]')].map((select) => [
        select.dataset.premise!,
        select.value,
      ]),
    );
  if (element.dataset.type === 'ordering')
    return [...element.querySelectorAll<HTMLElement>('[data-ordering-item]')].map(
      (item) => item.dataset.orderingItem!,
    );
  const inputs = [
    ...element.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea'),
  ];
  if (element.dataset.type === 'multiple_select')
    return inputs
      .filter((input) => input instanceof HTMLInputElement && input.checked)
      .map((input) => input.value);
  const checked = inputs.find((input) => input instanceof HTMLInputElement && input.checked);
  return checked?.value ?? inputs[0]?.value ?? '';
}
export function completion(
  question: QuestionDefinition,
  response: unknown,
  requireCorrect: boolean,
): { complete: boolean; correct: boolean | null; feedback: string[] } {
  if (question.type === 'essay' || question.type === 'open_response') {
    const result = evaluateEssay(String(response ?? ''), question);
    return { complete: result.complete, correct: null, feedback: result.feedback };
  }
  if (!responseComplete(question, response))
    return { complete: false, correct: null, feedback: ['Add a response first.'] };
  const correct = evaluateQuestion(question, response);
  return { complete: requireCorrect ? correct === true : true, correct, feedback: [] };
}
