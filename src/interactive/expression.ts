/**
 * The MCF 1.2 expression language (Section 27): tokenizer, parser, static checks, and evaluator.
 * No DOM, no host evaluator. Expressions become closures over a `Machine`.
 *
 * Inside the evaluator "undefined" is NaN and booleans are 0 and 1. Outside, undefined is `null`.
 */
import { LIMITS } from './limits.js';

export type ValueType = 'number' | 'boolean';
export type ExpressionCode = 'MCF_EXPRESSION_INVALID' | 'MCF_FIGURE_LIMIT_EXCEEDED';

/** `reason` is a stable key for translation; `message` is the English text. */
export class ExpressionError extends Error {
  constructor(
    readonly reason: string,
    message: string,
    /** Offsets into the source as it was written. */
    readonly start = 0,
    readonly end = start,
    readonly detail: Record<string, string> = {},
    readonly code: ExpressionCode = 'MCF_EXPRESSION_INVALID',
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------------- names

const ONE: Record<string, (x: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  sec: (x) => 1 / Math.cos(x),
  csc: (x) => 1 / Math.sin(x),
  cot: (x) => Math.cos(x) / Math.sin(x),
  exp: Math.exp,
  ln: Math.log,
  log10: Math.log10,
  log2: Math.log2,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  sign: Math.sign,
  floor: Math.floor,
  ceil: Math.ceil,
  trunc: Math.trunc,
  round: (x) => {
    const r = Math.trunc(x);
    return Math.abs(x - r) >= 0.5 ? r + Math.sign(x) : r;
  },
};
const mod = (a: number, b: number) => {
  const r = a % b;
  return r !== 0 && r < 0 !== b < 0 ? r + b : r;
};
const TWO: Record<string, (a: number, b: number) => number> = {
  atan2: Math.atan2,
  hypot: (a, b) => {
    const plain = Math.sqrt(a * a + b * b);
    return plain > 1e-140 && plain < 1e150 ? plain : Math.hypot(a, b);
  },
  mod,
};

/** Function name to its number of arguments; -2 means two or more. */
export const FUNCTIONS: ReadonlyMap<string, number> = new Map([
  ...Object.keys(ONE).map((name): [string, number] => [name, 1]),
  ...Object.keys(TWO).map((name): [string, number] => [name, 2]),
  ['min', -2],
  ['max', -2],
  ['clamp', 3],
]);
const FORMS = new Set(['if', 'sum', 'product', 'count', 'cell']);
const WORDS = new Set(['and', 'or', 'not']);
export const RESERVED: ReadonlySet<string> = new Set([
  ...WORDS,
  ...FORMS,
  'true',
  'false',
  'pi',
  'e',
  ...FUNCTIONS.keys(),
]);

/** Whether a string can be declared as a parameter, definition, argument, column, and so on. */
export const isName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(value) && !RESERVED.has(value);

// -------------------------------------------------------------------------------- tokens

export interface Token {
  type: 'number' | 'name' | 'operator' | 'end';
  text: string;
  start: number;
  end: number;
}

const LEARNER: Record<string, string> = {
  '\u2212': '-',
  '\u00d7': '*',
  '\u00b7': '*',
  '\u22c5': '*',
  '\u00f7': '/',
  '\u03c0': ' pi ',
};
const TOKEN =
  /[ \t\r\n]+|((?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)|([A-Za-z][A-Za-z0-9_]*)|(<=|>=|==|!=|[-+*/^(),<>])/y;

const hint = (character: string): string | undefined => {
  const power = '\u00b2\u00b3'.indexOf(character);
  if (power >= 0) return `Write a power with ^, for example x^${power + 2}.`;
  return {
    '=': 'Type an expression without an equals sign.',
    '\\': 'TeX is not read here. Write for example sqrt(x) or (a + b)/2.',
    '|': 'Write abs(x) for the size of x.',
    '[': 'Use round parentheses ( ).',
    '{': 'Use round parentheses ( ).',
    '\u221a': 'Write a square root as sqrt(x).',
  }[character];
};

export function tokenize(source: string, learner = false): Token[] {
  if (source.length > LIMITS.expression_characters)
    throw new ExpressionError(
      'too-long',
      `The expression is longer than ${LIMITS.expression_characters} characters.`,
      0,
      source.length,
      {},
      'MCF_FIGURE_LIMIT_EXCEEDED',
    );
  let text = source;
  let at = (index: number) => index;
  if (learner && /[\u2212\u00d7\u00b7\u22c5\u00f7\u03c0]/.test(source)) {
    const origin: number[] = [];
    text = '';
    for (let index = 0; index < source.length; index++) {
      const part = LEARNER[source[index]!] ?? source[index]!;
      for (let k = 0; k < part.length; k++) origin.push(index);
      text += part;
    }
    origin.push(source.length);
    at = (index) => origin[index]!;
  }
  const tokens: Token[] = [];
  let position = 0;
  while (position < text.length) {
    TOKEN.lastIndex = position;
    const match = TOKEN.exec(text);
    if (!match) {
      const character = String.fromCodePoint(text.codePointAt(position)!);
      throw new ExpressionError(
        'character',
        hint(character) ?? `The character “${character}” cannot be used here.`,
        at(position),
        at(position) + character.length,
        { character },
      );
    }
    const end = TOKEN.lastIndex;
    const type = match[1] ? 'number' : match[2] ? 'name' : match[3] ? 'operator' : null;
    if (type) {
      const token: Token = {
        type,
        text: match[0],
        start: at(position),
        end: at(end - 1) + 1,
      };
      if (type === 'number' && !Number.isFinite(Number(token.text)))
        throw new ExpressionError(
          'number-size',
          `The number ${token.text} is too large.`,
          token.start,
          token.end,
          { number: token.text },
        );
      if (type === 'name' && token.text.length > 32)
        throw new ExpressionError(
          'name-length',
          'A name has at most 32 characters.',
          token.start,
          token.end,
          { name: token.text },
        );
      tokens.push(token);
    }
    position = end;
  }
  tokens.push({ type: 'end', text: '', start: source.length, end: source.length });
  return tokens;
}

// -------------------------------------------------------------------------------- parser

interface Place {
  start: number;
  end: number;
}
export type Expr = Place &
  (
    | { kind: 'number'; value: number }
    | { kind: 'boolean'; value: boolean }
    | { kind: 'name'; name: string }
    | { kind: 'unary'; op: '-' | '+' | 'not'; arg: Expr }
    /** `implicit` marks multiplication written by juxtaposition in learner input. */
    | { kind: 'binary'; op: string; left: Expr; right: Expr; implicit?: boolean }
    | { kind: 'call'; name: string; args: Expr[] }
  );

export interface Parsed {
  source: string;
  root: Expr;
  nodes: number;
  learner: boolean;
}

const RELATIONS = new Set(['<', '<=', '>', '>=', '==', '!=']);
const limitFault = (reason: string, message: string, token: Token) =>
  new ExpressionError(reason, message, token.start, token.end, {}, 'MCF_FIGURE_LIMIT_EXCEEDED');

/** Syntax only; names and types are checked by `compile`. Throws `ExpressionError`. */
export function parseExpression(source: string, learner = false): Parsed {
  const tokens = tokenize(source, learner);
  let index = 0;
  let nodes = 0;
  let open = 0;
  const peek = () => tokens[index]!;
  const isOp = (...ops: string[]) => peek().type === 'operator' && ops.includes(peek().text);
  const isWord = (word: string) => peek().type === 'name' && peek().text === word;
  const node = <T extends Expr>(value: T): T => {
    nodes++;
    return value;
  };
  const binary = (op: string, left: Expr, right: Expr, implicit = false) =>
    node({
      kind: 'binary',
      op,
      left,
      right,
      start: left.start,
      end: right.end,
      ...(implicit && { implicit }),
    });
  const unexpected = (): ExpressionError => {
    const token = peek();
    const previous = tokens[index - 1];
    if (token.type === 'end')
      return open
        ? new ExpressionError(
            'unclosed',
            'A closing parenthesis is missing.',
            token.start,
            token.end,
          )
        : new ExpressionError(
            index ? 'unfinished' : 'empty',
            index ? 'The expression is not finished.' : 'The expression is empty.',
            token.start,
            token.end,
          );
    if (token.text === '*' && previous?.text === '*')
      return new ExpressionError(
        'double-star',
        'Write a power with ^, for example x^2.',
        previous.start,
        token.end,
      );
    if (token.text === ',' && learner && previous?.type === 'number')
      return new ExpressionError(
        'comma',
        'Write decimals with a point, for example 2.5.',
        token.start,
        token.end,
      );
    if (token.type === 'operator')
      return new ExpressionError(
        token.text === ')' && !open ? 'extra-parenthesis' : 'unexpected',
        token.text === ')' && !open
          ? 'There is a closing parenthesis too many.'
          : `“${token.text}” does not fit here.`,
        token.start,
        token.end,
        { text: token.text },
      );
    return new ExpressionError(
      'missing-operator',
      previous
        ? `Something is missing between “${previous.text}” and “${token.text}”, for example “*”.`
        : `“${token.text}” does not fit here.`,
      token.start,
      token.end,
      { before: previous?.text ?? '', text: token.text },
    );
  };
  const expectOp = (op: string) => {
    if (!isOp(op)) throw unexpected();
    return tokens[index++]!;
  };
  const openParenthesis = () => {
    const token = expectOp('(');
    if (++open > LIMITS.expression_parentheses)
      throw limitFault(
        'too-deep',
        `More than ${LIMITS.expression_parentheses} parentheses are open at once.`,
        token,
      );
  };
  const closeParenthesis = () => {
    const token = expectOp(')');
    open--;
    return token;
  };

  const expression = (): Expr => {
    let left = conjunction();
    while (isWord('or')) {
      index++;
      left = binary('or', left, conjunction());
    }
    return left;
  };
  const conjunction = (): Expr => {
    let left = negation();
    while (isWord('and')) {
      index++;
      left = binary('and', left, negation());
    }
    return left;
  };
  const negation = (): Expr => {
    const signs: Token[] = [];
    while (isWord('not')) signs.push(tokens[index++]!);
    return prefix(signs, comparison());
  };
  const prefix = (signs: Token[], operand: Expr): Expr => {
    let result = operand;
    for (let k = signs.length - 1; k >= 0; k--)
      result = node({
        kind: 'unary',
        op: signs[k]!.text as '-' | '+' | 'not',
        arg: result,
        start: signs[k]!.start,
        end: operand.end,
      });
    return result;
  };
  const comparison = (): Expr => {
    const left = additive();
    if (peek().type !== 'operator' || !RELATIONS.has(peek().text)) return left;
    const op = tokens[index++]!.text;
    const result = binary(op, left, additive());
    if (peek().type === 'operator' && RELATIONS.has(peek().text))
      throw new ExpressionError(
        'chained-comparison',
        'Comparisons cannot be chained. Join two comparisons with “and”.',
        peek().start,
        peek().end,
      );
    return result;
  };
  const additive = (): Expr => {
    let left = term();
    while (isOp('+', '-')) {
      const op = tokens[index++]!.text;
      left = binary(op, left, term());
    }
    return left;
  };
  const term = (): Expr => {
    let left = unary();
    for (;;) {
      if (isOp('*', '/')) {
        const op = tokens[index++]!.text;
        left = binary(op, left, unary());
      } else if (learner && (isOp('(') || (peek().type === 'name' && !WORDS.has(peek().text))))
        left = binary('*', left, power(), true);
      else return left;
    }
  };
  const signsBefore = () => {
    const signs: Token[] = [];
    while (isOp('-', '+')) signs.push(tokens[index++]!);
    return signs;
  };
  const unary = (): Expr => prefix(signsBefore(), power());
  const power = (): Expr => {
    const base = primary();
    if (!isOp('^')) return base;
    index++;
    return binary('^', base, prefix(signsBefore(), power()));
  };
  const primary = (): Expr => {
    const token = peek();
    if (isOp('(')) {
      openParenthesis();
      const inner = expression();
      const end = closeParenthesis().end;
      return { ...inner, start: token.start, end };
    }
    if (token.type === 'number') {
      index++;
      return node({
        kind: 'number',
        value: Number(token.text),
        start: token.start,
        end: token.end,
      });
    }
    if (token.type !== 'name' || WORDS.has(token.text)) throw unexpected();
    index++;
    const next = peek();
    const called = isOp('(') && (!learner || FUNCTIONS.has(token.text) || FORMS.has(token.text));
    if (called) {
      openParenthesis();
      const args = [expression()];
      while (isOp(',')) {
        index++;
        args.push(expression());
      }
      const end = closeParenthesis().end;
      // The declared index and the bare names of `count` and `cell` are not nodes.
      const bare =
        token.text === 'sum' || token.text === 'product' || token.text === 'count'
          ? 1
          : token.text === 'cell'
            ? 2
            : 0;
      for (const arg of args.slice(0, bare)) if (arg.kind === 'name') nodes--;
      return node({ kind: 'call', name: token.text, args, start: token.start, end });
    }
    if (token.text === 'true' || token.text === 'false')
      return node({
        kind: 'boolean',
        value: token.text === 'true',
        start: token.start,
        end: token.end,
      });
    if (FUNCTIONS.has(token.text) || FORMS.has(token.text))
      throw new ExpressionError(
        'function-without-call',
        next.type === 'name' || next.type === 'number'
          ? `Write ${token.text}(${next.text}) with parentheses.`
          : `“${token.text}” is a function and needs its argument in parentheses.`,
        token.start,
        token.end,
        { name: token.text },
      );
    return node({ kind: 'name', name: token.text, start: token.start, end: token.end });
  };

  const root = expression();
  if (peek().type !== 'end') throw unexpected();
  if (nodes > LIMITS.expression_nodes)
    throw limitFault(
      'too-many-nodes',
      `The expression has more than ${LIMITS.expression_nodes} parts.`,
      tokens[0]!,
    );
  return { source, root, nodes, learner };
}

// ----------------------------------------------------------------------- evaluation state

export type Fn = () => number;
export type LimitReason = 'operations' | 'terms';
const STOP = { stop: true };

/**
 * Holds the current values of all names. The language has no recursion, so every parameter,
 * argument, and index can have one fixed slot.
 */
/** Many evaluations together, each within its budget, took too much work. */
export class WorkLimit extends Error {}

export class Machine {
  readonly slots: number[] = [];
  /** Operations of all finished evaluations. */
  total = 0;
  /** Set when a term or operation limit made a result undefined. */
  limit: LimitReason | null = null;
  private operations = 0;
  private ceiling = Infinity;

  slot(value = NaN): number {
    return this.slots.push(value) - 1;
  }
  spend(cost: number): void {
    if ((this.operations += cost) > LIMITS.expression_operations) {
      this.limit = 'operations';
      throw STOP;
    }
  }
  /** Counts work outside expressions, such as the points of a drawing. */
  charge(cost: number): void {
    if ((this.total += cost) > this.ceiling) throw new WorkLimit();
  }
  /** Throws `WorkLimit` when `action` takes more than `cost` operations in all. */
  within<T>(cost: number, action: () => T): T {
    const enclosing = this.ceiling;
    this.ceiling = Math.min(enclosing, this.total + cost);
    try {
      return action();
    } finally {
      this.ceiling = enclosing;
    }
  }
  /** One evaluation of one expression, with a budget of its own. */
  run(fn: Fn): number {
    if (this.total > this.ceiling) throw new WorkLimit();
    const enclosing = this.operations;
    this.operations = 0;
    try {
      return fn();
    } catch (error) {
      if (error !== STOP && !(error instanceof RangeError)) throw error;
      this.limit = 'operations';
      return NaN;
    } finally {
      this.total += this.operations;
      this.operations = enclosing;
    }
  }
}

const NOTHING: ReadonlySet<string> = new Set();

export interface DatasetValues {
  columns: readonly string[];
  /** `null` marks a missing entry. */
  rows: readonly (readonly (number | null)[])[];
}
export type Entry =
  | { kind: 'value'; type: ValueType; read: Fn; uses: ReadonlySet<string> }
  | {
      kind: 'function';
      type: ValueType;
      args: readonly number[];
      /** Spends its own cost. */
      body: Fn;
      uses: ReadonlySet<string>;
    }
  | { kind: 'dataset'; data: DatasetValues };

/** A lexical scope. `Map` keeps names away from properties of host objects. */
export class Scope {
  private readonly names = new Map<string, Entry>();
  constructor(
    readonly machine: Machine,
    private readonly parent?: Scope,
  ) {}
  child(): Scope {
    return new Scope(this.machine, this);
  }
  declare(name: string, entry: Entry): this {
    this.names.set(name, entry);
    return this;
  }
  /** Declares a value kept in a slot and returns the slot. */
  variable(name: string, type: ValueType = 'number', uses: ReadonlySet<string> = NOTHING): number {
    const slot = this.machine.slot();
    const slots = this.machine.slots;
    this.declare(name, { kind: 'value', type, read: () => slots[slot]!, uses });
    return slot;
  }
  find(name: string): Entry | undefined {
    return this.names.get(name) ?? this.parent?.find(name);
  }
  *all(): Iterable<string> {
    yield* this.names.keys();
    if (this.parent) yield* this.parent.all();
  }
}

// ------------------------------------------------------------------------------- compile

export interface Compiled {
  type: ValueType;
  /** The names that `Entry.uses` of everything it refers to contains. */
  uses: ReadonlySet<string>;
  /** Runs without a budget of its own; the cost has been counted. */
  fn: Fn;
  /** Runs with the budget of one expression. */
  evaluate: Fn;
  constant: number | undefined;
}
interface Part {
  type: ValueType;
  fn: Fn;
  /** Operations that every evaluation spends; loops, calls, and branches add theirs when run. */
  cost: number;
  constant?: number;
}

const finite = (value: number) => (value - value === 0 ? value : NaN);
export const power = (a: number, b: number) => (b !== b ? NaN : finite(Math.pow(a, b)));

const ARITHMETIC: Record<string, (a: number, b: number) => number> = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
};
/** Binding strength of binary operators; relations have 4. */
const LEVEL: Record<string, number> = { or: 1, and: 2, '+': 5, '-': 5, '*': 6, '/': 6, '^': 8 };

/** Checks names, arity, and types, and builds the evaluator. Throws `ExpressionError`. */
export function compile(
  source: Parsed | string | number | boolean,
  scope: Scope,
  want?: ValueType,
): Compiled {
  if (typeof source === 'number' || typeof source === 'boolean') {
    const type = typeof source as ValueType;
    if (typeof source === 'number' && !Number.isFinite(source))
      throw new ExpressionError('number-size', 'The number is not finite.');
    if (want && type !== want) throw typeFault(type, want, { start: 0, end: 0 });
    const constant = Number(source);
    const fn = () => constant;
    return { type, uses: NOTHING, fn, evaluate: fn, constant };
  }
  const parsed = typeof source === 'string' ? parseExpression(source) : source;
  const { machine } = scope;
  const { slots } = machine;
  const uses = new Set<string>();

  const need = (part: Part, type: ValueType, at: Expr): Part => {
    if (part.type !== type) throw typeFault(part.type, type, at);
    return part;
  };
  const number = (expr: Expr, names: Scope) => need(build(expr, names), 'number', expr);
  const boolean = (expr: Expr, names: Scope) => need(build(expr, names), 'boolean', expr);
  const part = (fn: Fn, cost: number, constant?: number): Part => ({
    type: 'number',
    fn: constant === undefined ? fn : () => constant,
    cost,
    ...(constant !== undefined && { constant }),
  });
  const truth = (fn: Fn, cost: number): Part => ({ type: 'boolean', fn, cost });
  /** A part that is not always evaluated pays when it is. */
  const block = ({ fn, cost }: Part): Fn => {
    return () => {
      machine.spend(cost);
      return fn();
    };
  };
  const arity = (expr: Expr & { kind: 'call' }, count: number) => {
    const ok = count < 0 ? expr.args.length >= -count : expr.args.length === count;
    if (!ok)
      throw new ExpressionError(
        'arity',
        `“${expr.name}” takes ${count < 0 ? `at least ${-count}` : count} ${count === 1 ? 'argument' : 'arguments'}, not ${expr.args.length}.`,
        expr.start,
        expr.end,
        { name: expr.name, expected: String(Math.abs(count)), actual: String(expr.args.length) },
      );
  };
  const bareName = (expr: Expr, what: string): string => {
    if (expr.kind !== 'name')
      throw new ExpressionError(
        'name-expected',
        `Here stands the name of ${what}.`,
        expr.start,
        expr.end,
      );
    return expr.name;
  };
  const unknown = (expr: Expr & { name: string }, names: Scope, call: boolean) => {
    let message = `“${expr.name}” is not a known ${call ? 'function' : 'name'}.`;
    let reason = call ? 'unknown-function' : 'unknown-name';
    const detail: Record<string, string> = { name: expr.name };
    if (expr.name === 'log') {
      reason = 'log';
      message = '“log” is not defined. Use ln (natural logarithm) or log10.';
    } else if (parsed.learner) {
      const split = splitName(expr.name, new Set(names.all()));
      if (split) {
        reason = 'joined-names';
        detail['split'] = split.join('*');
        message = `“${expr.name}” is read as one name. For a product write ${detail['split']}.`;
      }
    }
    return new ExpressionError(reason, message, expr.start, expr.end, detail);
  };
  const datasetOf = (expr: Expr, names: Scope): DatasetValues => {
    const name = bareName(expr, 'a dataset');
    const entry = names.find(name);
    if (entry?.kind !== 'dataset')
      throw new ExpressionError(
        'unknown-dataset',
        `“${name}” is not a dataset.`,
        expr.start,
        expr.end,
        { name },
      );
    return entry.data;
  };

  const build = (expr: Expr, names: Scope): Part => {
    switch (expr.kind) {
      case 'number':
        return part(() => NaN, 1, expr.value);
      case 'boolean': {
        const value = Number(expr.value);
        return truth(() => value, 1);
      }
      case 'name': {
        const entry = names.find(expr.name);
        if (entry?.kind === 'value') {
          for (const use of entry.uses) uses.add(use);
          return { type: entry.type, fn: entry.read, cost: 1 };
        }
        if (entry)
          throw new ExpressionError(
            entry.kind === 'function' ? 'function-without-call' : 'dataset-as-value',
            entry.kind === 'function'
              ? `“${expr.name}” is a function and needs arguments in parentheses.`
              : `“${expr.name}” is a dataset. Read it with cell or count.`,
            expr.start,
            expr.end,
            { name: expr.name },
          );
        if (expr.name === 'pi') return part(() => NaN, 1, Math.PI);
        if (expr.name === 'e') return part(() => NaN, 1, Math.E);
        throw unknown(expr, names, false);
      }
      case 'unary': {
        if (expr.op === 'not') {
          const { fn, cost } = boolean(expr.arg, names);
          return truth(() => 1 - fn(), cost + 1);
        }
        // Runs of signs and long sums are flattened, so that they do not deepen the stack.
        let operand: Expr = expr;
        let signs = 0;
        let negative = false;
        while (operand.kind === 'unary' && operand.op !== 'not') {
          signs++;
          if (operand.op === '-') negative = !negative;
          operand = operand.arg;
        }
        const { fn, cost, constant } = number(operand, names);
        if (!negative) return part(fn, cost + signs, constant);
        return part(() => -fn(), cost + signs, constant === undefined ? undefined : -constant);
      }
      case 'binary':
        return binary(expr, names);
      case 'call':
        return call(expr, names);
    }
  };

  const binary = (expr: Expr & { kind: 'binary' }, names: Scope): Part => {
    if (expr.op === 'and' || expr.op === 'or') {
      const left = boolean(expr.left, names);
      const first = left.fn;
      const rest = block(boolean(expr.right, names));
      return expr.op === 'and'
        ? truth(() => (first() ? rest() : 0), left.cost + 1)
        : truth(() => (first() ? 1 : rest()), left.cost + 1);
    }
    const level = LEVEL[expr.op];
    if (level === 5 || level === 6) {
      const operands: Expr[] = [];
      const ops: string[] = [];
      let rest: Expr = expr;
      while (rest.kind === 'binary' && LEVEL[rest.op] === level) {
        operands.unshift(rest.right);
        ops.unshift(rest.op);
        rest = rest.left;
      }
      if (ops.length > 3) {
        const first = number(rest, names);
        const others = operands.map((operand) => number(operand, names));
        const read = others.map(({ fn }) => fn);
        const steps = ops.map((op) => ARITHMETIC[op]!);
        return part(
          () => {
            let total = first.fn();
            for (let k = 0; k < read.length; k++) total = finite(steps[k]!(total, read[k]!()));
            return total;
          },
          others.reduce((total, { cost }) => total + cost + 1, first.cost),
        );
      }
    }
    const left = number(expr.left, names);
    const right = number(expr.right, names);
    const a = left.fn;
    const b = right.fn;
    const cost = left.cost + right.cost + 1;
    const known = left.constant !== undefined && right.constant !== undefined;
    const arithmetic = (fn: Fn) => part(fn, cost, known ? fn() : undefined);
    const k = right.constant;
    switch (expr.op) {
      case '+':
        return arithmetic(() => finite(a() + b()));
      case '-':
        return arithmetic(() => finite(a() - b()));
      case '*':
        return arithmetic(() => finite(a() * b()));
      case '/':
        return arithmetic(() => finite(a() / b()));
      case '^':
        if (k === 2)
          return arithmetic(() => {
            const x = a();
            return finite(x * x);
          });
        return arithmetic(() => {
          const x = a();
          return x === x ? power(x, b()) : NaN;
        });
      case '<':
        return truth(() => (a() < b() ? 1 : 0), cost);
      case '<=':
        return truth(() => (a() <= b() ? 1 : 0), cost);
      case '>':
        return truth(() => (a() > b() ? 1 : 0), cost);
      case '>=':
        return truth(() => (a() >= b() ? 1 : 0), cost);
      case '==':
        return truth(() => (a() === b() ? 1 : 0), cost);
      default:
        return truth(() => {
          const x = a();
          const y = b();
          return x < y || x > y ? 1 : 0;
        }, cost);
    }
  };

  const loop = (expr: Expr & { kind: 'call' }, names: Scope): Part => {
    arity(expr, 4);
    const name = bareName(expr.args[0]!, 'the index');
    if (!isName(name))
      throw new ExpressionError(
        'reserved-name',
        `“${name}” is reserved and cannot be the index.`,
        expr.args[0]!.start,
        expr.args[0]!.end,
        { name },
      );
    const from = number(expr.args[1]!, names);
    const to = number(expr.args[2]!, names);
    const inner = names.child();
    const slot = inner.variable(name);
    const { fn: body, cost } = number(expr.args[3]!, inner);
    const first = from.fn;
    const last = to.fn;
    const sum = expr.name === 'sum';
    const integer = (value: number) => Number.isInteger(value) && Math.abs(value) <= 2 ** 53;
    return part(
      () => {
        const start = first();
        const end = last();
        if (!integer(start) || !integer(end)) return NaN;
        if (end - start + 1 > LIMITS.loop_terms) {
          machine.limit = 'terms';
          return NaN;
        }
        let total = sum ? 0 : 1;
        // Counting terms ends also where adding 1 no longer changes the index.
        const terms = end - start + 1;
        for (let n = 0; n < terms; n++) {
          machine.spend(cost);
          slots[slot] = start + n;
          const value = body();
          total = sum ? total + value : total * value;
          if (total - total !== 0) return NaN;
        }
        return total;
      },
      from.cost + to.cost + 1,
    );
  };

  const call = (expr: Expr & { kind: 'call' }, names: Scope): Part => {
    const { name, args } = expr;
    if (name === 'if') {
      arity(expr, 3);
      const condition = boolean(args[0]!, names);
      const yes = build(args[1]!, names);
      const no = need(build(args[2]!, names), yes.type, args[2]!);
      const test = condition.fn;
      const a = block(yes);
      const b = block(no);
      return { type: yes.type, fn: () => (test() ? a() : b()), cost: condition.cost + 1 };
    }
    if (name === 'sum' || name === 'product') return loop(expr, names);
    if (name === 'count') {
      arity(expr, 1);
      const data = datasetOf(args[0]!, names);
      return part(() => data.rows.length, 1);
    }
    if (name === 'cell') {
      arity(expr, 3);
      const data = datasetOf(args[0]!, names);
      const columnName = bareName(args[1]!, 'a column');
      const column = data.columns.indexOf(columnName);
      if (column < 0)
        throw new ExpressionError(
          'unknown-column',
          `The dataset has no column “${columnName}”.`,
          args[1]!.start,
          args[1]!.end,
          { name: columnName },
        );
      const row = number(args[2]!, names);
      const at = row.fn;
      return part(() => data.rows[at() - 1]?.[column] ?? NaN, row.cost + 1);
    }
    const known = FUNCTIONS.get(name);
    if (known !== undefined) {
      arity(expr, known);
      const parts = args.map((arg) => number(arg, names));
      const cost = parts.reduce((total, { cost }) => total + cost, 1);
      const [a, b, c] = parts.map(({ fn }) => fn) as [Fn, Fn, Fn];
      let fn: Fn;
      if (known === 1) {
        const f = ONE[name]!;
        fn = () => finite(f(a()));
      } else if (known === 2) {
        const f = TWO[name]!;
        fn = () => finite(f(a(), b()));
      } else if (known === 3) fn = () => Math.min(Math.max(a(), b()), c());
      else {
        const f = name === 'min' ? Math.min : Math.max;
        fn =
          parts.length === 2
            ? () => f(a(), b())
            : () =>
                parts.reduce(
                  (best, { fn }) => f(best, fn()),
                  name === 'min' ? Infinity : -Infinity,
                );
      }
      return part(
        fn,
        cost,
        parts.every(({ constant }) => constant !== undefined) ? fn() : undefined,
      );
    }
    const entry = names.find(name);
    if (!entry) throw unknown(expr, names, true);
    if (entry.kind !== 'function')
      throw new ExpressionError(
        'not-a-function',
        `“${name}” is not a function. For a product write ${name}*(…).`,
        expr.start,
        expr.end,
        { name },
      );
    arity(expr, entry.args.length);
    for (const use of entry.uses) uses.add(use);
    const parts = args.map((arg) => number(arg, names));
    const cost = parts.reduce((total, part) => total + part.cost, 1);
    const { body } = entry;
    const [slot, second] = entry.args as [number, number];
    const [a, b] = parts.map(({ fn }) => fn) as [Fn, Fn];
    if (parts.length === 1)
      return {
        type: entry.type,
        cost,
        fn: () => {
          const x = a();
          slots[slot] = x;
          return body();
        },
      };
    if (parts.length === 2)
      return {
        type: entry.type,
        cost,
        fn: () => {
          const x = a();
          const y = b();
          slots[slot] = x;
          slots[second] = y;
          return body();
        },
      };
    return {
      type: entry.type,
      cost,
      fn: () => {
        const values = parts.map(({ fn }) => fn());
        values.forEach((value, index) => (slots[entry.args[index]!] = value));
        return body();
      },
    };
  };

  const root = build(parsed.root, scope);
  if (want) need(root, want, parsed.root);
  if (parsed.learner) need(root, 'number', parsed.root);
  const fn = root.constant === undefined ? block(root) : root.fn;
  return {
    type: root.type,
    uses,
    fn,
    evaluate: root.constant === undefined ? () => machine.run(fn) : fn,
    constant: root.constant,
  };
}

const typeFault = (actual: ValueType, expected: ValueType, at: Place) =>
  new ExpressionError(
    expected === 'number' ? 'number-expected' : 'boolean-expected',
    expected === 'number'
      ? 'A number is needed here, not a condition that is true or false.'
      : 'A condition that is true or false is needed here, not a number.',
    at.start,
    at.end,
    { actual, expected },
  );

/** `xy` with the variables x and y gives [x, y]. */
function splitName(name: string, names: ReadonlySet<string>): string[] | null {
  if (!name) return [];
  for (let length = name.length; length > 0; length--) {
    const head = name.slice(0, length);
    if (!names.has(head) && head !== 'pi' && head !== 'e') continue;
    const rest = splitName(name.slice(length), names);
    if (rest) return [head, ...rest];
  }
  return null;
}

// --------------------------------------------------------------------------- definitions

export interface DefinitionSource {
  id: string;
  expression: string | number | boolean;
  arguments?: readonly string[];
}

/** Compiles a definition against `scope` (which holds the earlier ones) and returns its entry. */
export function compileDefinition(
  definition: DefinitionSource,
  scope: Scope,
  /** Wraps the reader of a value, for caching. */
  cache: (read: Fn, uses: ReadonlySet<string>) => Fn = (read) => read,
): Entry & { kind: 'value' | 'function' } {
  if (!definition.arguments) {
    const { type, evaluate, uses } = compile(definition.expression, scope);
    return { kind: 'value', type, read: cache(evaluate, uses), uses };
  }
  const inner = scope.child();
  const args = definition.arguments.map((name) => inner.variable(name));
  const { type, fn, uses } = compile(definition.expression, inner);
  return { kind: 'function', type, args, body: fn, uses };
}

// -------------------------------------------------------------------------- one-off use

export interface EvaluationContext {
  values?: Readonly<Record<string, number | boolean>>;
  definitions?: readonly DefinitionSource[];
  datasets?: readonly ({ id: string } & DatasetValues)[];
  learner?: boolean;
}
export type Value = number | boolean | null;

export function scopeFrom(context: EvaluationContext = {}): Scope {
  const machine = new Machine();
  const scope = new Scope(machine);
  for (const [name, value] of Object.entries(context.values ?? {}))
    machine.slots[scope.variable(name, typeof value === 'number' ? 'number' : 'boolean')] =
      Number(value);
  for (const data of context.datasets ?? []) scope.declare(data.id, { kind: 'dataset', data });
  for (const definition of context.definitions ?? [])
    scope.declare(definition.id, compileDefinition(definition, scope));
  return scope;
}
export const toValue = (type: ValueType, raw: number): Value =>
  type === 'boolean' ? raw !== 0 : Number.isFinite(raw) ? raw : null;

/** Checks and evaluates one expression. Throws `ExpressionError`; `null` means undefined. */
export function evaluateExpression(
  source: string | number | boolean,
  context: EvaluationContext = {},
): Value {
  const scope = scopeFrom(context);
  const compiled = compile(
    typeof source === 'string' ? parseExpression(source, context.learner) : source,
    scope,
  );
  return toValue(compiled.type, compiled.evaluate());
}

// --------------------------------------------------------------------------------- echo

const levelOf = (expr: Expr) =>
  expr.kind === 'binary'
    ? (LEVEL[expr.op] ?? 4)
    : expr.kind === 'unary'
      ? expr.op === 'not'
        ? 3
        : 7
      : 9;

/** Pieces of the echo of an expression; `sup` raises the pieces inside. */
export type Echo = string | { sup: Echo[] };

/** How an expression was understood: every product is written and `(1/2)·x` is grouped. */
export function echo(expr: Expr): Echo[] {
  const wrap = (child: Expr, on: boolean): Echo[] =>
    on ? ['(', ...echo(child), ')'] : echo(child);
  switch (expr.kind) {
    case 'number':
      return [String(expr.value)];
    case 'boolean':
      return [String(expr.value)];
    case 'name':
      return [expr.name === 'pi' ? 'π' : expr.name];
    case 'unary':
      return [
        expr.op === 'not' ? 'not ' : expr.op === '-' ? '−' : '+',
        ...wrap(expr.arg, levelOf(expr.arg) <= levelOf(expr)),
      ];
    case 'call':
      return [
        `${expr.name}(`,
        ...expr.args.flatMap((arg, index) => (index ? [', ', ...echo(arg)] : echo(arg))),
        ')',
      ];
    case 'binary': {
      const level = levelOf(expr);
      if (expr.op === '^')
        return [...wrap(expr.left, levelOf(expr.left) < 9), { sup: echo(expr.right) }];
      const slash = (child: Expr) => child.kind === 'binary' && child.op === '/';
      const left = wrap(
        expr.left,
        levelOf(expr.left) < level ||
          slash(expr.left) ||
          (expr.op === '/' && levelOf(expr.left) === level),
      );
      const right = wrap(
        expr.right,
        levelOf(expr.right) <= level || (level === 6 && levelOf(expr.right) === 7),
      );
      const sign = { '*': '·', '/': '/', '-': ' − ', '<=': ' ≤ ', '>=': ' ≥ ', '!=': ' ≠ ' }[
        expr.op
      ];
      return [...left, sign ?? ` ${expr.op} `, ...right];
    }
  }
}
/** The echo as one line of text. */
export const echoText = (pieces: Echo[]): string =>
  pieces
    .map((piece) => {
      if (typeof piece === 'string') return piece;
      const inner = echoText(piece.sup);
      return /^[A-Za-z0-9.π]+$/.test(inner) ? `^${inner}` : `^(${inner})`;
    })
    .join('');
