/**
 * Responses and results of the question types that MCF 1.1 has (Sections 14, 15, and 32 of
 * MCF 1.2-rc.1, which states the 1.1 rules exactly). Runs in a browser and needs no DOM.
 */
import type { Question, Tolerance } from './model.js';

export type ResponseStatus =
  | 'correct'
  | 'partial'
  | 'incorrect'
  | 'complete'
  | 'incomplete'
  | 'unanswered'
  | 'invalid'
  | 'pending'
  | 'ungraded';
export interface ResponseResult {
  status: ResponseStatus;
  /** Earned share of the points for automatic evaluation, otherwise null. */
  fraction: number | null;
  feedback: string[];
  /** Why the response is invalid, for the learner. */
  message?: string;
}
type Scored = Omit<Question, 'points' | 'required'>;

export const unanswered = (): ResponseResult => ({
  status: 'unanswered',
  fraction: 0,
  feedback: [],
});
export const invalid = (message: string): ResponseResult => ({
  status: 'invalid',
  fraction: null,
  feedback: [],
  message,
});
export const scored = (fraction: number, feedback: string[] = []): ResponseResult => ({
  status: fraction === 1 ? 'correct' : fraction === 0 ? 'incorrect' : 'partial',
  fraction,
  feedback,
});
export const completed = (complete: boolean): ResponseResult => ({
  status: complete ? 'complete' : 'incomplete',
  fraction: null,
  feedback: [],
});

const OBJECTIVE = new Set<string>([
  'multiple_choice',
  'multiple_select',
  'true_false',
  'numeric',
  'short_answer',
  'matching',
  'ordering',
  'expression',
  'matrix',
  'manipulative',
]);
/** The evaluation mode of a question, by default that of Section 13.1. */
export function evaluationOf(
  question: Pick<Question, 'type'> & Partial<Question>,
): NonNullable<Question['evaluation']> {
  if (question.evaluation) return question.evaluation;
  if (OBJECTIVE.has(question.type)) return 'automatic';
  if (question.type === 'essay' || question.type === 'code') return 'manual';
  if (question.type === 'observation') return 'completion';
  return question.minimum_words !== undefined ||
    question.minimum_sentences !== undefined ||
    question.keywords !== undefined ||
    question.minimum_keywords !== undefined
    ? 'completion'
    : 'ungraded';
}

// -------------------------------------------------------------------------------- text

/** Unicode full case folding, which JavaScript does not offer. */
export function foldCase(text: string): string {
  let result = '';
  for (const character of text)
    result +=
      character === '\u0131'
        ? character
        : character === '\u1E9E'
          ? 'ss'
          : [...character.toUpperCase()].map((upper) => upper.toLowerCase()).join('');
  return result;
}
export const isBlank = (text: string): boolean => !/\P{White_Space}/u.test(text);

/** Section 14.5. */
export function normalizeText(text: string, options: Question['normalization'] = {}): string {
  const form = options.unicode ?? 'NFC';
  const unicode = (value: string) => (form === 'none' ? value : value.normalize(form));
  text = unicode(text);
  if (options.trim ?? true) text = text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  if (options.collapse_whitespace) text = text.replace(/\p{White_Space}+/gu, ' ');
  return options.case_sensitive ? text : unicode(foldCase(text));
}

const plain = (text: string) => text.normalize('NFC').replace(/[\\`*_~#>[\]()|]/g, ' ');
const wordsOf = (text: string): string[] => text.match(/[^\p{White_Space}\p{P}]+/gu) ?? [];

/** Words, sentences, and the number of `keywords` that occur (Section 14.7). */
export function countText(text: string, keywords: readonly string[] = []) {
  const source = plain(text);
  const words = wordsOf(source);
  const folded = ` ${words.map(foldCase).join(' ')} `;
  return {
    words: words.length,
    sentences: source
      .split(/[.!?]/)
      .slice(0, -1)
      .filter((part) => !isBlank(part)).length,
    keywords: keywords.filter((keyword) => {
      const sequence = wordsOf(plain(keyword)).map(foldCase);
      return sequence.length > 0 && folded.includes(` ${sequence.join(' ')} `);
    }).length,
  };
}

// ----------------------------------------------------------------------------- numbers

type Decimal = { digits: bigint; exponent: number };
/** The decimal number that JavaScript writes for `value`: 0.1 is one tenth. */
function decimal(value: number): Decimal {
  const [, whole, fraction = '', exponent = '0'] = /^(-?\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(
    String(value),
  )!;
  return { digits: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
}
const scaled = ({ digits, exponent }: Decimal, to: number) => digits * 10n ** BigInt(exponent - to);
const absolute = (value: Decimal): Decimal => ({
  ...value,
  digits: value.digits < 0n ? -value.digits : value.digits,
});

/**
 * Section 32.3. The numbers are compared as the decimals that are written, so 16.001 is
 * within 0.001 of 16 although the nearest binary fractions are a little further apart.
 */
export function withinTolerance(
  response: number,
  answer: number,
  tolerance: Tolerance | undefined,
): boolean {
  if (response === answer) return true;
  if (tolerance === undefined || !Number.isFinite(response) || !Number.isFinite(answer))
    return false;
  const allowed = typeof tolerance === 'number' ? { absolute: tolerance } : tolerance;
  const r = decimal(response);
  const a = decimal(answer);
  const low = Math.min(r.exponent, a.exponent);
  const difference = absolute({ digits: scaled(r, low) - scaled(a, low), exponent: low });
  const within = (limit: Decimal) => {
    const common = Math.min(difference.exponent, limit.exponent);
    return scaled(difference, common) <= scaled(limit, common);
  };
  if (allowed.absolute !== undefined && within(decimal(allowed.absolute))) return true;
  if (allowed.relative === undefined) return false;
  const relative = decimal(allowed.relative);
  return within({
    digits: relative.digits * absolute(a).digits,
    exponent: relative.exponent + a.exponent,
  });
}

/**
 * The number, and the unit after it, that a learner typed. Undefined when the text does not
 * start with a number in ordinary notation.
 */
export function readNumber(text: string): { value: number; unit?: string } | undefined {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(?![\d.,])\s*(.*)$/su.exec(
    text.replace(/\u2212/g, '-').trim(),
  );
  if (!match) return;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return;
  return match[2] ? { value, unit: match[2] } : { value };
}

// --------------------------------------------------------------------------- responses

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** The distinct known IDs of a list response, or undefined. */
function idList(value: unknown, known: string[]): string[] | undefined {
  return Array.isArray(value) &&
    value.every((id) => typeof id === 'string' && known.includes(id)) &&
    new Set(value).size === value.length
    ? value
    : undefined;
}
const idsOf = (items: ReadonlyArray<{ id: string }> | undefined) =>
  (items ?? []).map((item) => item.id);
const texts = (...feedback: Array<string | undefined>) =>
  feedback.filter((text): text is string => !!text);

/** The number a `numeric` response stands for; NaN for another unit. */
function numericValue(question: Scored, response: unknown): number | undefined {
  if (typeof response === 'number') return Number.isFinite(response) ? response : undefined;
  if (
    !record(response) ||
    typeof response.value !== 'number' ||
    !Number.isFinite(response.value) ||
    Object.keys(response).some((key) => key !== 'value' && key !== 'unit') ||
    !(response.unit === undefined || typeof response.unit === 'string')
  )
    return;
  const unit = response.unit?.trim();
  return unit && question.unit !== undefined && unit !== question.unit.trim()
    ? Number.NaN
    : response.value;
}

/** The first feedback case that `matches` says yes to. */
export function matchingCase(
  question: Scored,
  result: ResponseResult,
  matches: (answer: unknown, tolerance: Tolerance | undefined) => boolean,
): ResponseResult {
  if (result.status === 'correct') return result;
  const found = question.feedback_cases?.find((item) =>
    matches(item.answer, item.tolerance ?? question.tolerance),
  );
  return found ? { ...result, feedback: [...result.feedback, found.feedback] } : result;
}

/** Evaluate a response to one of the types of MCF 1.1; undefined for any other type. */
export function evaluateBasic(question: Scored, response: unknown): ResponseResult | undefined {
  const answer = question.answer as any;
  switch (question.type) {
    case 'multiple_choice': {
      if (response === null || response === undefined) return unanswered();
      const option = question.options?.find((item) => item.id === response);
      if (!option) return invalid('Choose one of the options.');
      return scored(option.weight ?? (option.id === answer ? 1 : 0), texts(option.feedback));
    }
    case 'multiple_select': {
      if (response === null || response === undefined) return unanswered();
      const selected = idList(response, idsOf(question.options));
      if (!selected) return invalid('Choose among the options, each at most once.');
      if (!selected.length) return unanswered();
      const right = selected.filter((id) => answer.includes(id)).length;
      const wrong = selected.length - right;
      const wrongTotal = question.options!.length - answer.length;
      const fraction =
        question.scoring === 'partial'
          ? Math.max(0, right / answer.length - (wrongTotal ? wrong / wrongTotal : 0))
          : Number(right === answer.length && !wrong);
      const chosen = question.options!.filter((option) => selected.includes(option.id));
      return scored(fraction, texts(...chosen.map((option) => option.feedback)));
    }
    case 'true_false':
      if (response === null || response === undefined) return unanswered();
      if (typeof response !== 'boolean') return invalid('Choose true or false.');
      return scored(Number(response === answer));
    case 'numeric': {
      if (response === null || response === undefined) return unanswered();
      const value = numericValue(question, response);
      if (value === undefined) return invalid('Enter a number, for example 3.5 or 1e-3.');
      return matchingCase(
        question,
        scored(Number(withinTolerance(value, answer, question.tolerance))),
        (other, tolerance) => withinTolerance(value, other as number, tolerance),
      );
    }
    case 'short_answer': {
      if (response === null || response === undefined) return unanswered();
      if (typeof response !== 'string') return invalid('Enter a text.');
      if (isBlank(response)) return unanswered();
      const own = normalizeText(response, question.normalization);
      const same = (text: unknown) => normalizeText(text as string, question.normalization) === own;
      return matchingCase(
        question,
        scored(Number((question.answers ?? [answer]).some(same))),
        same,
      );
    }
    case 'essay':
    case 'open_response': {
      if (response === null || response === undefined) return unanswered();
      if (typeof response !== 'string') return invalid('Enter a text.');
      if (isBlank(response)) return unanswered();
      const mode = evaluationOf(question);
      return mode === 'completion'
        ? completed(textComplete(question, response))
        : { status: mode === 'manual' ? 'pending' : 'ungraded', fraction: null, feedback: [] };
    }
    case 'matching': {
      if (response === null || response === undefined) return unanswered();
      const premises = idsOf(question.premises);
      if (!record(response)) return invalid('Choose a response for each item.');
      const pairs = Object.entries(response);
      if (!pairs.length) return unanswered();
      const used = idsOf(question.responses).filter((id) => pairs.some(([, to]) => to === id));
      if (
        pairs.some(([from, to]) => !premises.includes(from) || !used.includes(to as string)) ||
        (!question.reuse_responses && used.length !== pairs.length)
      )
        return invalid('Each response can be used only once.');
      const right = premises.filter((id) => response[id] === answer[id]).length;
      return scored(
        share(question, right, premises.length),
        texts(
          ...premises.map(
            (id) => question.responses?.find((item) => item.id === response[id])?.feedback,
          ),
        ),
      );
    }
    case 'ordering': {
      if (response === null || response === undefined) return unanswered();
      const order = idList(response, idsOf(question.items));
      if (!order) return invalid('Each item can occur only once.');
      if (!order.length) return unanswered();
      const right = (answer as string[]).filter((id, index) => order[index] === id).length;
      return scored(share(question, right, answer.length));
    }
  }
  return undefined;
}
export const share = (question: Scored, right: number, total: number): number =>
  question.scoring === 'partial' ? right / total : Number(right === total);

/** Whether a text satisfies every completion condition of the question. */
export function textComplete(question: Scored, text: string): boolean {
  if (isBlank(text)) return false;
  const count = countText(text, question.keywords);
  return (
    count.words >= (question.minimum_words ?? 0) &&
    count.sentences >= (question.minimum_sentences ?? 0) &&
    count.keywords >= (question.minimum_keywords ?? question.keywords?.length ?? 0)
  );
}
