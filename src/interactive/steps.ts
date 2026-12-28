/** `mountSteps`: a worked example that opens one step at a time (Section 31). */
import { plainRich, type RichRenderer } from './figure.js';
import { fill, LABELS, type Labels } from './labels.js';
import type { ParameterValues, QuestionSource, StepsSource } from './types.js';
import { el } from './vdom.js';

export interface StepsOptions {
  renderRich?: RichRenderer;
  labels?: Partial<Labels>;
  /**
   * Shows the formative question of a step in `target`. The host owns questions, feedback, and
   * evaluation; no answer may block the next step. May return a function that cleans up.
   */
  renderCheck?: (target: HTMLElement, question: QuestionSource) => void | (() => void);
  /** Shows a figure of the lesson with these values. Without it there is no button. */
  showFigure?: (figure: string, values: ParameterValues) => void;
  /** Number of steps that are open at first; 1 by default. */
  shown?: number;
  /** `aria-level` of the title; steps are one level below. 3 by default. */
  headingLevel?: number;
  onChange?: (state: { shown: number; total: number }) => void;
}
export interface StepsHandle {
  readonly element: HTMLElement;
  getShown(): number;
  setShown(count: number): void;
  showAll(): void;
  destroy(): void;
}

export function mountSteps(
  element: HTMLElement,
  steps: StepsSource,
  options: StepsOptions = {},
): StepsHandle {
  const { ownerDocument: document } = element;
  const original = [...element.childNodes];
  const labels: Labels = { ...LABELS, ...options.labels };
  const rich = options.renderRich ?? plainRich;
  const level = options.headingLevel ?? 3;
  const total = steps.steps.length;
  const cleanups: (() => void)[] = [];
  let shown = 0;

  const block = (name: string, source: string, inline = false) => {
    const made = el(document, 'div', { class: name });
    rich(made, source, inline);
    return made;
  };
  const heading = (made: HTMLElement, at: number) => {
    made.setAttribute('role', 'heading');
    made.setAttribute('aria-level', String(at));
    return made;
  };
  const root = el(document, 'div', { class: 'mcf-ui mcf-steps', role: 'group' });
  const title = heading(block('mcf-title', steps.title, true), level);
  title.id = `mcf-${Math.random().toString(36).slice(2, 9)}`;
  root.setAttribute('aria-labelledby', title.id);
  root.append(title);
  if (steps.introduction) root.append(block('mcf-introduction', steps.introduction));

  const list = el(document, 'ol', { class: 'mcf-step-list' });
  const heads: HTMLElement[] = [];
  const items = steps.steps.map((step, index) => {
    const name = el(
      document,
      'div',
      { class: 'mcf-step-title', tabindex: -1 },
      el(document, 'span', { class: 'mcf-step-number' }, fill(labels.step, { number: index + 1 })),
    );
    if (step.title) {
      const text = el(document, 'span');
      rich(text, step.title, true);
      name.append(' ', text);
    }
    heads.push(heading(name, level + 1));
    const item = el(
      document,
      'li',
      { class: 'mcf-step' },
      name,
      block('mcf-step-content', step.content),
    );
    if (step.hint) {
      const hint = block('mcf-step-hint', step.hint);
      hint.id = `${title.id}-hint${index}`;
      hint.classList.add('mcf-closed');
      const button = el(
        document,
        'button',
        { type: 'button', class: 'mcf-button', 'aria-expanded': 'false', 'aria-controls': hint.id },
        labels.hint,
      );
      button.addEventListener('click', () => {
        const open = hint.classList.toggle('mcf-closed');
        button.setAttribute('aria-expanded', String(!open));
      });
      item.append(button, hint);
    }
    if (step.check) {
      const target = el(document, 'div', { class: 'mcf-step-check' });
      item.append(target);
      if (options.renderCheck) {
        const cleanup = options.renderCheck(target, step.check);
        if (cleanup) cleanups.push(cleanup);
      } else rich(target, step.check.prompt, false);
    }
    const { figure } = step;
    if (figure && options.showFigure) {
      const button = el(
        document,
        'button',
        { type: 'button', class: 'mcf-button' },
        labels.showInFigure,
      );
      button.addEventListener('click', () => options.showFigure!(figure.id, { ...figure.set }));
      item.append(button);
    }
    list.append(item);
    return item;
  });
  root.append(list);
  const conclusion = steps.conclusion ? block('mcf-conclusion', steps.conclusion) : null;
  if (conclusion) root.append(conclusion);

  const next = el(
    document,
    'button',
    { type: 'button', class: 'mcf-button mcf-primary' },
    labels.showNext,
  );
  const all = el(document, 'button', { type: 'button', class: 'mcf-button' }, labels.showAll);
  const again = el(document, 'button', { type: 'button', class: 'mcf-button' }, labels.startOver);
  const progress = el(document, 'span', { class: 'mcf-hint', role: 'status' });
  root.append(
    el(document, 'div', { class: 'mcf-row mcf-step-controls' }, next, all, again, progress),
  );

  /** `focus` is the step whose title gets the keyboard focus. */
  const show = (count: number, focus = -1, tell = true) => {
    shown = Math.max(1, Math.min(total, Math.round(count)));
    items.forEach((item, index) => item.classList.toggle('mcf-closed', index >= shown));
    conclusion?.classList.toggle('mcf-closed', shown < total);
    next.hidden = all.hidden = shown === total;
    again.hidden = total === 1 || shown < total;
    progress.textContent = fill(labels.progress, { shown, total });
    if (focus >= 0) heads[focus]!.focus();
    if (tell) options.onChange?.({ shown, total });
  };
  next.addEventListener('click', () => show(shown + 1, shown));
  all.addEventListener('click', () => show(total, Math.min(shown, total - 1)));
  again.addEventListener('click', () => show(1, 0));
  show(options.shown ?? 1, -1, false);
  element.replaceChildren(root);
  return {
    element,
    getShown: () => shown,
    setShown: (count) => show(count),
    showAll: () => show(total),
    destroy: () => {
      cleanups.forEach((cleanup) => cleanup());
      element.replaceChildren(...original);
    },
  };
}
