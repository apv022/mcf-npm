/**
 * `mountQuestionInput`: input for the question types added in 1.2. It produces the response
 * values of Section 32.1; the host evaluates and gives feedback.
 */
import {
  compile,
  echo,
  ExpressionError,
  parseExpression,
  scopeFrom,
  type Echo,
} from './expression.js';
import { plainRich, type FigureHandle, type RichRenderer } from './figure.js';
import { formatNumber, plainNumber } from './format.js';
import { fill, LABELS, type Labels } from './labels.js';
import type { ParameterValues, QuestionSource } from './types.js';
import { el } from './vdom.js';

export type MatrixResponse = (number | string | null)[][];
export type ObservationResponse = Record<string, number | string | null>[];
export type QuestionResponse =
  string | ParameterValues | MatrixResponse | ObservationResponse | null;
export type InputType = 'expression' | 'matrix' | 'manipulative' | 'observation' | 'code';
export const INPUT_TYPES: readonly InputType[] = [
  'expression',
  'matrix',
  'manipulative',
  'observation',
  'code',
];

export interface InputState {
  /** `null` is unanswered. */
  response: QuestionResponse;
  /** False when the response cannot be read; it must not be counted as an attempt. */
  valid: boolean;
  /** What is wrong, in words for the learner. */
  message: string;
}
export interface QuestionInputOptions {
  renderRich?: RichRenderer;
  labels?: Partial<Labels>;
  /** Response to start with. */
  response?: QuestionResponse;
  /** ID of the element that names the input, usually the prompt. */
  labelledBy?: string;
  disabled?: boolean;
  /** The mounted figure that a `manipulative` or `observation` question refers to. */
  figure?: FigureHandle | null;
  onChange?: (state: InputState) => void;
}
export interface QuestionInputHandle {
  readonly element: HTMLElement;
  getState(): InputState;
  setResponse(response: QuestionResponse): void;
  /** A disabled `manipulative` input keeps its values when the figure changes. */
  setDisabled(disabled: boolean): void;
  focus(): void;
  destroy(): void;
}

interface Part {
  state(): InputState;
  set(response: QuestionResponse): void;
  focus(): void;
  destroy?(): void;
}
interface Setting {
  document: Document;
  root: HTMLElement;
  labels: Labels;
  rich: RichRenderer;
  question: QuestionSource;
  figure: FigureHandle | null;
  id: string;
  name: Record<string, string>;
  changed(): void;
  disabled(): boolean;
  announce(text: string): void;
}
const OK = { valid: true, message: '' };

/** Mounts the input for a question of one of `INPUT_TYPES`. Throws for other types. */
export function mountQuestionInput(
  element: HTMLElement,
  question: QuestionSource,
  options: QuestionInputOptions = {},
): QuestionInputHandle {
  const { ownerDocument: document } = element;
  const original = [...element.childNodes];
  const labels: Labels = { ...LABELS, ...options.labels };
  const root = el(document, 'div', { class: `mcf-ui mcf-input mcf-input-${question.type}` });
  const live = el(document, 'div', { class: 'mcf-live', role: 'status' });
  let disabled = options.disabled ?? false;
  const build = {
    expression: expressionInput,
    matrix: matrixInput,
    manipulative: manipulativeInput,
    observation: observationInput,
    code: codeInput,
  }[question.type as InputType] as ((setting: Setting) => Part) | undefined;
  if (!build) throw new Error(`There is no input for the question type “${question.type}”.`);
  const apply = () => {
    for (const control of root.querySelectorAll<HTMLInputElement>('input, textarea, button'))
      control.disabled = disabled;
    root.classList.toggle('mcf-disabled', disabled);
  };
  const part = build({
    document,
    root,
    labels,
    rich: options.renderRich ?? plainRich,
    question,
    figure: options.figure?.interactive ? options.figure : null,
    id: `mcf-${Math.random().toString(36).slice(2, 9)}`,
    name: options.labelledBy
      ? { 'aria-labelledby': options.labelledBy }
      : { 'aria-label': labels.answer },
    changed: () => {
      if (disabled) apply();
      options.onChange?.(part.state());
    },
    disabled: () => disabled,
    announce: (text) => (live.textContent = text),
  });
  root.append(live);
  if (options.response !== undefined && options.response !== null) part.set(options.response);
  apply();
  element.replaceChildren(root);
  return {
    element,
    getState: () => part.state(),
    setResponse: (response) => {
      part.set(response);
      apply();
    },
    setDisabled: (value) => {
      disabled = value;
      apply();
    },
    focus: () => part.focus(),
    destroy: () => {
      part.destroy?.();
      element.replaceChildren(...original);
    },
  };
}

// ---------------------------------------------------------------------------- expression

/** Reads a learner expression; `null` when it is blank. */
function read(source: string, names: readonly string[]) {
  if (!source.trim()) return null;
  const values = Object.fromEntries(names.map((name) => [name, 1]));
  const parsed = parseExpression(source, true);
  compile(parsed, scopeFrom({ values }));
  return parsed.root;
}
const faultOf = (error: unknown): ExpressionError => {
  if (error instanceof ExpressionError) return error;
  throw error;
};
function writeEcho(document: Document, target: HTMLElement, pieces: Echo[]) {
  target.replaceChildren(
    ...pieces.map((piece) => {
      if (typeof piece === 'string') return document.createTextNode(piece);
      const raised = el(document, 'sup');
      writeEcho(document, raised, piece.sup);
      return raised;
    }),
  );
}

function expressionInput({ document, root, labels, question, id, name, changed }: Setting): Part {
  const names = ((question['variables'] as { id: string }[] | undefined) ?? []).map(({ id }) => id);
  if (question['equivalence'] === 'constant' && !names.includes('C')) names.push('C');
  const input = el(document, 'input', {
    type: 'text',
    class: 'mcf-text mcf-code-font',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    'aria-describedby': `${id}-echo ${id}-help`,
    ...name,
  });
  const echoed = el(document, 'div', {
    class: 'mcf-echo',
    id: `${id}-echo`,
    'aria-live': 'polite',
  });
  const help = el(document, 'p', { class: 'mcf-hint', id: `${id}-help` }, labels.expressionHelp);
  if (names.length) help.append(` ${fill(labels.names, { names: names.join(', ') })}`);
  const keys = el(document, 'div', { class: 'mcf-row mcf-keys' });
  for (const [text, insert] of [
    ['x^□', '^'],
    ['( )', '()'],
    ['√', 'sqrt()'],
    ['·', '*'],
    ['/', '/'],
    ['π', 'π'],
  ] as const) {
    const button = el(
      document,
      'button',
      { type: 'button', class: 'mcf-button mcf-key', 'aria-label': insert },
      text,
    );
    button.addEventListener('click', () => {
      input.focus();
      insertText(input, insert);
      if (insert.endsWith(')')) {
        const at = input.selectionStart! - 1;
        input.setSelectionRange(at, at);
      }
    });
    keys.append(button);
  }
  root.append(input, echoed, keys, help);

  let timer = 0;
  const state = (): InputState => {
    const source = input.value;
    if (!source.trim()) return { response: null, ...OK };
    try {
      read(source, names);
      return { response: source, ...OK };
    } catch (error) {
      return { response: source, valid: false, message: faultOf(error).message };
    }
  };
  const show = (final: boolean) => {
    const source = input.value;
    echoed.classList.remove('mcf-fault');
    input.removeAttribute('aria-invalid');
    try {
      const root = read(source, names);
      if (!root) {
        echoed.textContent = labels.emptyExpression;
        echoed.classList.add('mcf-hint');
        return;
      }
      const formula = el(document, 'span', { class: 'mcf-formula' });
      writeEcho(document, formula, echo(root));
      echoed.replaceChildren(`${labels.readAs} `, formula);
      echoed.classList.remove('mcf-hint');
    } catch (error) {
      const fault = faultOf(error);
      // An expression that is still being typed is not a mistake.
      if (!final && ['unfinished', 'unclosed'].includes(fault.reason)) {
        echoed.textContent = '…';
        return;
      }
      echoed.classList.remove('mcf-hint');
      echoed.classList.add('mcf-fault');
      input.setAttribute('aria-invalid', 'true');
      const part = source.slice(fault.start, fault.end);
      echoed.replaceChildren(
        ...(part && fault.start > 0
          ? [
              el(
                document,
                'span',
                { class: 'mcf-code-font' },
                source.slice(0, fault.start),
                el(document, 'mark', {}, part),
                source.slice(fault.end),
              ),
              el(document, 'br'),
            ]
          : []),
        fault.message,
      );
    }
  };
  const view = document.defaultView!;
  input.addEventListener('input', () => {
    view.clearTimeout(timer);
    timer = view.setTimeout(() => show(false), 250);
    changed();
  });
  input.addEventListener('blur', () => {
    view.clearTimeout(timer);
    show(true);
  });
  show(false);
  return {
    state,
    set: (response) => {
      input.value = typeof response === 'string' ? response : '';
      show(true);
    },
    focus: () => input.focus(),
    destroy: () => view.clearTimeout(timer),
  };
}

// -------------------------------------------------------------------------------- matrix

function matrixInput({ document, root, labels, rich, question, id, name, changed }: Setting): Part {
  const answer = question['answer'] as unknown[][];
  const rowLabels = question['row_labels'] as string[] | undefined;
  const columnLabels = question['column_labels'] as string[] | undefined;
  const fault = el(document, 'p', { class: 'mcf-fault', id: `${id}-fault`, 'aria-live': 'polite' });
  const cells = answer.map((row, r) =>
    row.map((_, c) => {
      const input = el(document, 'input', {
        type: 'text',
        class: 'mcf-text mcf-cell',
        autocomplete: 'off',
        autocapitalize: 'off',
        spellcheck: 'false',
        size: 6,
        'aria-describedby': `${id}-fault`,
      });
      input.addEventListener('input', () => {
        mark(input);
        changed();
      });
      input.addEventListener('blur', () => mark(input, true));
      input.addEventListener('keydown', (event) => {
        const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], Enter: [1, 0] }[event.key];
        if (move) {
          const next = cells[r + move[0]!]?.[c + move[1]!];
          if (!next && event.key === 'Enter') return;
          event.preventDefault();
          next?.focus();
          next?.select();
        }
      });
      return input;
    }),
  );
  const heading = (source: string) => {
    const made = el(document, 'th', {});
    rich(made, source, true);
    return made;
  };
  const table = el(document, 'table', { class: 'mcf-matrix' });
  if (columnLabels)
    table.append(
      el(
        document,
        'tr',
        {},
        ...(rowLabels ? [el(document, 'td')] : []),
        ...columnLabels.map((text) => {
          const made = heading(text);
          made.setAttribute('scope', 'col');
          return made;
        }),
      ),
    );
  cells.forEach((row, r) => {
    const line = el(document, 'tr');
    if (rowLabels) {
      const made = heading(rowLabels[r]!);
      made.setAttribute('scope', 'row');
      line.append(made);
    }
    row.forEach((input, c) => {
      const kinds = [
        'mcf-entry',
        r === 0 && 'mcf-top',
        r === cells.length - 1 && 'mcf-bottom',
        c === 0 && 'mcf-first',
        c === row.length - 1 && 'mcf-last',
      ];
      input.setAttribute('aria-label', fill(labels.entry, { row: r + 1, column: c + 1 }));
      line.append(el(document, 'td', { class: kinds.filter(Boolean).join(' ') }, input));
    });
    table.append(line);
  });
  root.append(
    el(document, 'div', { class: 'mcf-table-wrap', role: 'group', ...name }, table),
    fault,
  );
  const messageOf = (input: HTMLInputElement): string => {
    try {
      read(input.value, []);
      return '';
    } catch (error) {
      return faultOf(error).message;
    }
  };
  const mark = (input: HTMLInputElement, final = false) => {
    const message = messageOf(input);
    if (message && !final) return;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    fault.textContent = first();
  };
  const first = () => {
    for (const [r, row] of cells.entries())
      for (const [c, input] of row.entries())
        if (input.getAttribute('aria-invalid')) {
          const message = messageOf(input);
          const place = fill(labels.entry, { row: r + 1, column: c + 1 });
          if (message) return `${place[0]!.toUpperCase()}${place.slice(1)}: ${message}`;
        }
    return '';
  };
  return {
    state: () => {
      const response = cells.map((row) =>
        row.map(({ value }) => {
          const text = value.trim();
          if (!text) return null;
          return /^-?(?:\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : text;
        }),
      );
      const messages = cells.flat().map(messageOf).filter(Boolean);
      return {
        response: response.flat().every((entry) => entry === null) ? null : response,
        valid: !messages.length,
        message: messages[0] ?? '',
      };
    },
    set: (response) => {
      const rows = Array.isArray(response) ? (response as MatrixResponse) : [];
      cells.forEach((row, r) =>
        row.forEach((input, c) => {
          input.value = String(rows[r]?.[c] ?? '');
          mark(input, true);
        }),
      );
    },
    focus: () => cells[0]![0]!.focus(),
  };
}

// -------------------------------------------------------------------------- manipulative

function manipulativeInput(setting: Setting): Part {
  const { document, root, labels, figure, changed, disabled } = setting;
  if (!figure) {
    root.append(el(document, 'p', { class: 'mcf-notice' }, labels.noFigure));
    return {
      state: () => ({ response: null, ...OK }),
      set: () => undefined,
      focus: () => undefined,
    };
  }
  let response: ParameterValues | null = null;
  const go = el(document, 'button', { type: 'button', class: 'mcf-button' }, labels.goToFigure);
  go.addEventListener('click', () => {
    figure.element.scrollIntoView({ block: 'center' });
    figure.element.querySelector<HTMLElement>('.mcf-panel input')?.focus({ preventScroll: true });
  });
  root.append(
    el(
      document,
      'div',
      { class: 'mcf-row' },
      el(document, 'span', { class: 'mcf-hint' }, labels.setInFigure),
      go,
    ),
  );
  const stop = figure.onChange(({ parameters, by }) => {
    if (disabled() || by !== 'hand') return;
    response = parameters;
    changed();
  });
  return {
    state: () => ({ response: response && { ...response }, ...OK }),
    set: (values) => {
      response =
        values && typeof values === 'object' && !Array.isArray(values) ? { ...values } : null;
      if (response) figure.setParameters(response);
    },
    focus: () => go.focus(),
    destroy: stop,
  };
}

// --------------------------------------------------------------------------- observation

interface Column {
  id: string;
  label: string;
  type?: 'number' | 'text';
  unit?: string;
  expression?: string | number;
}

function observationInput(setting: Setting): Part {
  const { document, root, labels, rich, question, figure, name, changed, announce } = setting;
  const columns = question['columns'] as Column[];
  const minimum = (question['minimum_rows'] as number | undefined) ?? 1;
  const head = el(document, 'tr', {}, el(document, 'th', { scope: 'col' }, '#'));
  const titles = columns.map(({ label, unit }) => {
    const cell = el(document, 'th', { scope: 'col' });
    const text = el(document, 'span');
    rich(text, label, true);
    cell.append(text, ...(unit ? [` (${unit})`] : []));
    head.append(cell);
    return (text.textContent ?? '').trim();
  });
  head.append(
    el(
      document,
      'th',
      { scope: 'col' },
      el(document, 'span', { class: 'mcf-live' }, labels.actions),
    ),
  );
  const body = el(document, 'tbody');
  const status = el(document, 'span', { class: 'mcf-hint' });
  const rows: HTMLInputElement[][] = [];

  const add = (values: (string | undefined)[] = []): HTMLInputElement[] => {
    const inputs = columns.map(({ type }, c) => {
      const input = el(document, 'input', {
        type: 'text',
        class: type === 'text' ? 'mcf-text mcf-cell mcf-words' : 'mcf-text mcf-cell',
        autocomplete: 'off',
        ...(type !== 'text' && { inputmode: 'decimal' }),
      });
      input.value = values[c] ?? '';
      input.addEventListener('input', () => {
        if (!faulty(c, input)) input.removeAttribute('aria-invalid');
        count();
        changed();
      });
      input.addEventListener('blur', () => {
        if (faulty(c, input)) input.setAttribute('aria-invalid', 'true');
      });
      return input;
    });
    const remove = el(document, 'button', { type: 'button', class: 'mcf-button mcf-icon' }, '×');
    remove.addEventListener('click', () => {
      const index = rows.indexOf(inputs);
      rows.splice(index, 1);
      line.remove();
      if (!rows.length) add();
      number();
      announce(fill(labels.removed, { number: index + 1 }));
      (rows[Math.min(index, rows.length - 1)]?.[0] ?? remove).focus();
      changed();
    });
    const line = el(
      document,
      'tr',
      {},
      el(document, 'th', { scope: 'row' }),
      ...inputs.map((input) => el(document, 'td', {}, input)),
      el(document, 'td', {}, remove),
    );
    rows.push(inputs);
    body.append(line);
    return inputs;
  };
  const parse = (text: string): number => {
    const clean = text.trim().replace(/−/g, '-');
    return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(clean) ? Number(clean) : NaN;
  };
  const faulty = (c: number, { value }: HTMLInputElement) =>
    columns[c]!.type !== 'text' && value.trim() !== '' && !Number.isFinite(parse(value));
  const complete = (row: HTMLInputElement[]) =>
    row.every((input, c) => input.value.trim() !== '' && !faulty(c, input));
  const count = () =>
    (status.textContent = fill(labels.rows, { count: rows.filter(complete).length, minimum }));
  /** Renumbers the rows after one was added or removed. */
  const number = () => {
    [...body.rows].forEach((line, r) => {
      line.cells[0]!.textContent = String(r + 1);
      rows[r]!.forEach((input, c) =>
        input.setAttribute(
          'aria-label',
          `${titles[c]}, ${fill(labels.entry, { row: r + 1, column: c + 1 })}`,
        ),
      );
      line
        .querySelector('button')!
        .setAttribute('aria-label', fill(labels.removeRow, { number: r + 1 }));
    });
    count();
  };
  const start = () => {
    rows.length = 0;
    body.replaceChildren();
    for (let n = 0; n < Math.min(minimum, 20); n++) add();
    number();
  };
  const buttons = el(document, 'div', { class: 'mcf-row' });
  const recorded = columns.some(({ expression }) => expression !== undefined);
  if (recorded && figure) {
    const record = el(
      document,
      'button',
      { type: 'button', class: 'mcf-button mcf-primary' },
      labels.record,
    );
    record.addEventListener('click', () => {
      const values = columns.map(({ expression }) => {
        const value = expression === undefined ? null : figure.evaluate(expression);
        return typeof value === 'number' ? plainNumber(Number(value.toPrecision(6))) : undefined;
      });
      // The first row that is still empty takes the values.
      const empty = rows.findIndex((row) => row.every(({ value }) => !value.trim()));
      const row = empty >= 0 ? rows[empty]! : add();
      values.forEach((value, c) => (row[c]!.value = value ?? row[c]!.value));
      number();
      announce(
        `${fill(labels.recorded, { number: rows.indexOf(row) + 1 })} ${values
          .flatMap((value, c) =>
            value === undefined ? [] : [`${titles[c]} ${formatNumber(Number(value))}`],
          )
          .join(', ')}`,
      );
      changed();
    });
    buttons.append(record);
  } else if (recorded) root.append(el(document, 'p', { class: 'mcf-notice' }, labels.noFigure));
  const more = el(document, 'button', { type: 'button', class: 'mcf-button' }, labels.addRow);
  more.addEventListener('click', () => {
    const row = add();
    number();
    row[0]!.focus();
    changed();
  });
  buttons.append(more, status);
  root.append(
    el(
      document,
      'div',
      { class: 'mcf-table-wrap', role: 'group', ...name },
      el(
        document,
        'table',
        { class: 'mcf-table mcf-observation' },
        el(document, 'thead', {}, head),
        body,
      ),
    ),
    buttons,
  );
  start();
  return {
    state: () => {
      const filled = rows.filter((row) => row.some(({ value }) => value.trim()));
      const wrong = filled.some((row) => row.some((input, c) => faulty(c, input)));
      return {
        response: filled.length
          ? filled.map((row) =>
              Object.fromEntries(
                row.map((input, c) => {
                  const text = input.value;
                  const { id, type } = columns[c]!;
                  if (!text.trim()) return [id, null];
                  if (type === 'text') return [id, text];
                  const value = parse(text);
                  return [id, Number.isFinite(value) ? value : text];
                }),
              ),
            )
          : null,
        valid: !wrong,
        message: wrong ? labels.needNumber : '',
      };
    },
    set: (response) => {
      start();
      if (!Array.isArray(response)) return;
      (response as ObservationResponse).forEach((values, r) => {
        const row = rows[r] ?? add();
        columns.forEach(({ id }, c) => (row[c]!.value = String(values[id] ?? '')));
      });
      number();
    },
    focus: () => rows[0]![0]!.focus(),
  };
}

// ---------------------------------------------------------------------------------- code

function codeInput({ document, root, labels, rich, question, id, name, changed }: Setting): Part {
  const starter = (question['starter'] as string | undefined) ?? '';
  const language = question['language'] as string;
  const tests =
    (question['tests'] as
      { expected: string; input?: string; description?: string }[] | undefined) ?? [];
  const unit = /^\t/m.test(starter) ? '\t' : /python/i.test(language) ? '    ' : '  ';
  const area = el(document, 'textarea', {
    class: 'mcf-text mcf-code-font mcf-code',
    rows: Math.max(8, Math.min(24, starter.split('\n').length + 3)),
    spellcheck: 'false',
    autocapitalize: 'off',
    autocomplete: 'off',
    wrap: 'off',
    'aria-describedby': `${id}-help`,
    ...name,
  });
  area.value = starter;
  let leaving = false;
  area.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      leaving = true;
      return;
    }
    if (event.key === 'Shift') return;
    if (event.key === 'Tab' && !leaving && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      indent(area, unit, event.shiftKey);
    } else if (event.key === 'Enter' && !event.isComposing) {
      const before = area.value.slice(0, area.selectionStart);
      const margin = /[^\n]*$/.exec(before)![0].match(/^[ \t]*/)![0];
      if (margin) {
        event.preventDefault();
        insertText(area, `\n${margin}`);
      }
    }
    leaving = false;
  });
  area.addEventListener('blur', () => (leaving = false));
  area.addEventListener('input', changed);
  root.append(
    el(document, 'div', { class: 'mcf-row' }, el(document, 'span', { class: 'mcf-tag' }, language)),
    area,
    el(
      document,
      'p',
      { class: 'mcf-hint', id: `${id}-help` },
      `${labels.codeHelp} ${labels.codeNotRun}`,
    ),
  );
  if (starter) {
    const again = el(
      document,
      'button',
      { type: 'button', class: 'mcf-button' },
      labels.restoreStarter,
    );
    again.addEventListener('click', () => {
      area.focus();
      area.select();
      insertText(area, starter);
    });
    root.append(again);
  }
  if (tests.length) {
    const list = el(document, 'ul', { class: 'mcf-tests' });
    for (const { description, input, expected } of tests) {
      const item = el(document, 'li');
      if (description) {
        const text = el(document, 'div');
        rich(text, description, true);
        item.append(text);
      }
      const code = (text: string) => el(document, 'code', { class: 'mcf-code-font' }, text);
      item.append(
        el(
          document,
          'div',
          { class: 'mcf-test' },
          ...(input ? [code(input), ' → '] : []),
          code(expected),
        ),
      );
      list.append(item);
    }
    root.append(el(document, 'details', {}, el(document, 'summary', {}, labels.tests), list));
  }
  return {
    state: () => ({ response: area.value.trim() ? area.value : null, ...OK }),
    set: (response) => {
      area.value = typeof response === 'string' ? response : starter;
    },
    focus: () => area.focus(),
  };
}

/** Inserts text at the selection so that undo works. */
function insertText(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  // The only way that keeps the undo history; the fallback fires the event itself.
  if (field.ownerDocument.execCommand?.('insertText', false, text)) return;
  field.setRangeText(text, field.selectionStart!, field.selectionEnd!, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
function indent(area: HTMLTextAreaElement, unit: string, back: boolean) {
  const { selectionStart: from, selectionEnd: to, value } = area;
  if (!back && from === to) {
    insertText(area, unit);
    return;
  }
  const start = value.lastIndexOf('\n', from - 1) + 1;
  const lines = value.slice(start, to).split('\n');
  const changed = lines.map((line) =>
    back ? line.replace(new RegExp(`^(?:${unit}|[ \\t]{1,${unit.length}})`), '') : unit + line,
  );
  if (changed.join('\n') === lines.join('\n')) return;
  area.setSelectionRange(start, to);
  insertText(area, changed.join('\n'));
  const end = start + changed.join('\n').length;
  const first = changed[0]!.length - lines[0]!.length;
  area.setSelectionRange(
    Math.max(start, from + first),
    from === to ? Math.max(start, from + first) : end,
  );
}
