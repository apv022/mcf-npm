/** `mountFigure`: the interactive reader of one figure (Sections 28 to 30, 33, 34). */
import { ChronoControls } from './clock.js';
import { CircuitView } from './circuit.js';
import { TimelineView } from './chrono.js';
import { ExpressionError, toValue, WorkLimit, type Value } from './expression.js';
import { FlowView } from './flow.js';
import { formatNumber } from './format.js';
import { fill, LABELS, type Labels } from './labels.js';
import { DRAWING_OPERATIONS } from './limits.js';
import { acceptsValue, DatasetError, FigureProgram, parseCsv } from './model.js';
import { ParameterControl, readable } from './controls.js';
import { Measure } from './place.js';
import { PlaneView, stops } from './plane.js';
import { SpaceView } from './space.js';
import { TableView } from './tabular.js';
import type { FigureSource, ParameterValues } from './types.js';
import { el } from './vdom.js';
import type { DataTable, View, ViewContext } from './view.js';

/** Writes rich content (Markdown and TeX) into an empty element. */
export type RichRenderer = (target: HTMLElement, source: string, inline: boolean) => void;

export interface FigureOptions {
  /** The host's renderer for Markdown and TeX. Without one, the source is shown as text. */
  renderRich?: RichRenderer;
  /** Address of a packaged image, from a package path or `asset:ID`. The runtime loads nothing. */
  resolveAsset?: (
    reference: string,
  ) => string | null | undefined | Promise<string | null | undefined>;
  /** Contents of datasets with a `source`, by dataset name: CSV text or rows. */
  datasets?: Readonly<Record<string, string | readonly (readonly (number | null)[])[]>>;
  labels?: Partial<Labels>;
  /** Parameter values to start with, for example from saved learner state. */
  parameters?: ParameterValues;
  /** Called when the interactive version cannot be shown and the fallback stays. */
  onFailure?: (reason: string, error?: unknown) => void;
}
export interface FigureState {
  parameters: ParameterValues;
  /** Model time at the cursor; `null` without a model or a run. */
  time: number | null;
  /** `hand` for the learner, `host` for a call of the handle. */
  by: 'hand' | 'host';
}
export interface ObservationValue {
  /** The authored label, rich content. */
  label: string;
  unit?: string;
  /** `null` is undefined. */
  value: number | null;
}
export interface FigureHandle {
  /** False when the fallback is shown instead. */
  readonly interactive: boolean;
  readonly element: HTMLElement;
  getParameters(): ParameterValues;
  /** Sets the values that the parameters accept and ignores others. */
  setParameters(values: ParameterValues): void;
  getObservations(): ObservationValue[];
  /**
   * The value of an expression that sees what the observations see, at the time cursor or in the
   * end state. `null` is undefined. Throws `ExpressionError` for a faulty expression.
   */
  evaluate(expression: string | number | boolean, at?: 'cursor' | 'end'): Value;
  /** Calls `listener` after every change; returns a function that stops it. */
  onChange(listener: (state: FigureState) => void): () => void;
  reset(): void;
  /** Removes the interactive version and restores the static content. */
  destroy(): void;
}

export const plainRich: RichRenderer = (target, source) => {
  target.textContent = source.replace(/\$/g, '');
};

/** The static version of a figure (Section 33.2), for hosts that have none in the page. */
export function renderFallback(
  document: Document,
  figure: FigureSource,
  options: FigureOptions = {},
): HTMLElement {
  const rich = options.renderRich ?? plainRich;
  const root = el(document, 'div', { class: 'mcf-fallback' });
  const add = (name: string, source: string, inline = false) => {
    const part = el(document, 'div', { class: name });
    rich(part, source, inline);
    root.append(part);
  };
  if (figure.title) add('mcf-title', figure.title, true);
  // The order of Section 33.2, which is also the order of 1.1 output.
  const { image, table, text } = figure.fallback ?? {};
  if (image && options.resolveAsset) {
    const picture = el(document, 'img', { alt: figure.description });
    void Promise.resolve(options.resolveAsset(image)).then((address) => {
      if (address) picture.src = address;
    });
    root.append(picture);
  }
  root.append(el(document, 'p', { class: 'mcf-description' }, figure.description));
  if (table) {
    const cell = (tag: 'th' | 'td', value: string | number) => {
      const made = el(document, tag, tag === 'th' ? { scope: 'col' } : {});
      if (typeof value === 'number') made.textContent = formatNumber(value, 6);
      else rich(made, value, true);
      return made;
    };
    root.append(
      el(
        document,
        'div',
        { class: 'mcf-table-wrap', tabindex: 0, role: 'group' },
        el(
          document,
          'table',
          { class: 'mcf-table' },
          el(
            document,
            'thead',
            {},
            el(document, 'tr', {}, ...table.columns.map((c) => cell('th', c))),
          ),
          el(
            document,
            'tbody',
            {},
            ...table.rows.map((row) => el(document, 'tr', {}, ...row.map((c) => cell('td', c)))),
          ),
        ),
      ),
    );
  }
  if (text) add('mcf-fallback-text', text);
  if (figure.caption) add('mcf-caption', figure.caption);
  return root;
}

const uniqueId = () => `mcf-${Math.random().toString(36).slice(2, 9)}`;

export function mountFigure(
  element: HTMLElement,
  figure: FigureSource,
  options: FigureOptions = {},
): FigureHandle {
  const original = [...element.childNodes];
  const labels: Labels = { ...LABELS, ...options.labels };
  try {
    const rows: Record<string, readonly (readonly (number | null)[])[]> = {};
    for (const { id, source, columns } of figure.datasets ?? []) {
      if (source === undefined) continue;
      const given = options.datasets?.[id];
      if (given === undefined) throw new DatasetError(`The data of “${id}” is missing.`);
      rows[id] = typeof given === 'string' ? parseCsv(given, columns) : given;
    }
    const program = new FigureProgram(figure, { rows });
    if (program.problems.length) throw program.problems[0];
    if (options.parameters) program.setParameters(accepted(figure, options.parameters));
    return new MountedFigure(element, original, figure, program, labels, options);
  } catch (error) {
    return failed(element, original, figure, options, labels, error);
  }
}
const accepted = (figure: FigureSource, values: ParameterValues): ParameterValues =>
  Object.fromEntries(
    (figure.parameters ?? [])
      .filter((parameter) => Object.hasOwn(values, parameter.id))
      .filter((parameter) => acceptsValue(parameter, values[parameter.id]))
      .map(({ id }) => [id, values[id]!]),
  );

const RUN_LIMIT = new Error('run limit');

/** Leaves or restores the static content and says why. */
function failed(
  element: HTMLElement,
  original: Node[],
  figure: FigureSource,
  options: FigureOptions,
  labels: Labels,
  error: unknown,
): FigureHandle {
  const { ownerDocument: document } = element;
  const reason =
    error === RUN_LIMIT
      ? labels.failedRun
      : error instanceof WorkLimit
        ? labels.failedDrawing
        : error instanceof DatasetError
          ? labels.failedData
          : error instanceof ExpressionError || (error as { code?: string } | null)?.code
            ? labels.failedExpression
            : labels.failedOther;
  const content = original.some((node) => node.nodeType === 1 || node.textContent?.trim())
    ? original
    : [renderFallback(document, figure, options)];
  element.replaceChildren(
    ...content,
    el(
      document,
      'p',
      { class: 'mcf-ui mcf-notice', role: 'note' },
      fill(labels.failed, { reason }),
    ),
  );
  options.onFailure?.(reason, error);
  const values = Object.fromEntries((figure.parameters ?? []).map(({ id, value }) => [id, value]));
  return {
    interactive: false,
    element,
    getParameters: () => ({ ...values }),
    setParameters: () => undefined,
    getObservations: () => [],
    evaluate: () => null,
    onChange: () => () => undefined,
    reset: () => undefined,
    destroy: () => element.replaceChildren(...original),
  };
}

class MountedFigure implements FigureHandle {
  interactive = true;
  private readonly document: Document;
  private readonly root: HTMLElement;
  private readonly viewsBox: HTMLElement;
  private readonly views: { view: View; holder: HTMLElement; box: HTMLElement }[] = [];
  private readonly controls: ParameterControl[] = [];
  private readonly readouts: { name: string; output: HTMLElement; read: () => number }[] = [];
  private clock: ChronoControls | null = null;
  private readonly live: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly tables: { box: HTMLDetailsElement; update: () => void }[] = [];
  private readonly listeners = new Set<(state: FigureState) => void>();
  private readonly observer: ResizeObserver;
  private readonly assets = new Map<string, string | null>();
  private readonly measure: Measure;
  private readonly rich: RichRenderer;
  private readonly prefix = uniqueId();
  private popover: { view: View; key: string; element: HTMLElement } | null = null;
  private frame = 0;
  private settle = 0;
  private touched = new Set<string>();
  private inner: FigureHandle | null = null;
  private destroyed = false;

  constructor(
    readonly element: HTMLElement,
    private readonly original: Node[],
    private readonly figure: FigureSource,
    private readonly program: FigureProgram,
    private readonly labels: Labels,
    private readonly options: FigureOptions,
  ) {
    if (program.run?.status === 'limit') throw RUN_LIMIT;
    const document = (this.document = element.ownerDocument);
    this.rich = options.renderRich ?? plainRich;
    this.measure = new Measure(document);
    const { prefix } = this;
    this.root = el(document, 'div', {
      class: 'mcf-ui mcf-figure',
      role: 'group',
      'aria-describedby': `${prefix}-description`,
    });
    if (figure.title) {
      const title = el(document, 'div', { class: 'mcf-title', id: `${prefix}-title` });
      this.rich(title, figure.title, true);
      this.root.append(title);
      this.root.setAttribute('aria-labelledby', `${prefix}-title`);
    } else this.root.setAttribute('aria-label', labels.description);
    this.live = el(document, 'div', { class: 'mcf-live', role: 'status', 'aria-live': 'polite' });
    this.notice = el(
      document,
      'p',
      { class: 'mcf-notice', role: 'note', hidden: true },
      labels.limit,
    );

    this.viewsBox = el(document, 'div', { class: 'mcf-views' });
    const context = this.context();
    program.views.forEach((compiled, index) => {
      const view = this.create(context, compiled, index);
      const box = el(document, 'section', { class: `mcf-view mcf-view-${compiled.source.type}` });
      const { title, description } = compiled.source;
      if (title) {
        const name = el(document, 'div', { class: 'mcf-view-title', id: `${prefix}-view${index}` });
        this.rich(name, title, true);
        box.append(name);
        box.setAttribute('aria-labelledby', name.id);
      } else box.setAttribute('aria-label', fill(labels.view, { number: index + 1 }));
      const holder = el(document, 'div', { class: 'mcf-holder' });
      holder.append(view.element);
      const svg = view.element.querySelector(':scope > svg:not([role])');
      if (svg && !svg.hasAttribute('aria-hidden')) {
        svg.setAttribute('role', 'group');
        if (title) svg.setAttribute('aria-labelledby', `${prefix}-view${index}`);
        else svg.setAttribute('aria-label', fill(labels.view, { number: index + 1 }));
        svg.setAttribute('aria-describedby', `${prefix}-description`);
      }
      box.append(holder);
      if (description)
        box.append(el(document, 'p', { class: 'mcf-view-description' }, description));
      this.views.push({ view, holder, box });
      this.viewsBox.append(box);
    });
    const panel = this.buildPanel();
    // The controls follow the first view, so that both fit on a small screen.
    if (panel) {
      this.views[0]!.box.after(panel);
      this.root.classList.add('mcf-has-panel');
    }
    this.root.append(this.viewsBox, this.notice);
    if (figure.caption) {
      const caption = el(document, 'div', { class: 'mcf-caption' });
      this.rich(caption, figure.caption, false);
      this.root.append(caption);
    }
    this.root.append(this.buildFoot(), this.live);
    element.replaceChildren(this.root);
    this.root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.popover) return;
      event.stopPropagation();
      this.closePopover(true);
    });
    this.observer = new ResizeObserver(() => this.redraw());
    this.observer.observe(this.viewsBox);
    // Another font size or theme can change what fits.
    document.fonts?.ready.then(() => !this.destroyed && this.redraw()).catch(() => undefined);
    try {
      this.render();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  private create(
    context: ViewContext,
    compiled: FigureProgram['views'][number],
    index: number,
  ): View {
    switch (compiled.source.type) {
      case 'plot':
      case 'diagram':
        return new PlaneView(context, compiled, index);
      case 'space':
        return new SpaceView(context, compiled, index);
      case 'flow':
        return new FlowView(context, compiled);
      case 'timeline':
        return new TimelineView(context, compiled, index);
      case 'circuit':
        return new CircuitView(context, compiled);
      case 'table':
        return new TableView(context, compiled);
    }
  }

  private context(): ViewContext {
    return {
      document: this.document,
      program: this.program,
      labels: this.labels,
      prefix: this.prefix,
      measure: this.measure,
      rich: this.rich,
      asset: (reference) => {
        const known = this.assets.get(reference);
        if (known !== undefined) return known;
        this.assets.set(reference, null);
        void Promise.resolve(this.options.resolveAsset?.(reference)).then((address) => {
          if (!address || this.destroyed) return;
          this.assets.set(reference, address);
          this.redraw();
        });
        return this.assets.get(reference) ?? null;
      },
      change: (values) => this.change(values),
      toggle: (view, key, name, source) => this.toggle(view, key, name, source),
      open: (view) => (this.popover?.view === view ? this.popover.key : null),
      redraw: () => this.redraw(),
      moved: () => undefined,
      announce: (text) => this.announce(text),
    };
  }

  // ---- the parts beside the views

  private buildPanel(): HTMLElement | null {
    const { document, labels, figure, program } = this;
    const parameters = figure.parameters ?? [];
    const turns = figure.views.some(({ type }) => type === 'space');
    if (!parameters.length && !figure.model && !program.observations.length) {
      if (!turns) return null;
    }
    const panel = el(document, 'section', { class: 'mcf-panel', 'aria-label': labels.controls });
    if (program.observations.length) {
      const list = el(document, 'dl', { class: 'mcf-readouts', 'aria-label': labels.readouts });
      for (const { label, unit, read } of program.observations) {
        const name = el(document, 'dt');
        this.rich(name, label, true);
        const output = el(document, 'dd');
        const number = el(document, 'span', { class: 'mcf-number' });
        output.append(
          number,
          ...(unit ? [' ', el(document, 'span', { class: 'mcf-unit' }, unit)] : []),
        );
        list.append(el(document, 'div', {}, name, output));
        this.readouts.push({
          name: '',
          output: number,
          read,
        });
        // The accessible text is read back from the rendered label.
        this.readouts.at(-1)!.name = readable(name);
      }
      panel.append(list);
    }
    for (const parameter of parameters) {
      const control = new ParameterControl(
        document,
        parameter,
        labels,
        this.prefix,
        this.rich,
        (value) => this.change({ [parameter.id]: value }),
      );
      this.controls.push(control);
      panel.append(control.element);
    }
    if (figure.model) {
      this.clock = new ChronoControls(document, program, labels, this.prefix, this.rich, () => {
        this.after('hand', 't');
      });
      panel.append(this.clock.element);
    }
    if (parameters.length || figure.model || turns) {
      const reset = el(
        document,
        'button',
        { type: 'button', class: 'mcf-button mcf-reset' },
        labels.reset,
      );
      reset.addEventListener('click', () => this.restart('hand'));
      panel.append(reset);
    }
    return panel;
  }

  private buildFoot(): HTMLElement {
    const { document, labels, figure, prefix, program } = this;
    const foot = el(document, 'div', { class: 'mcf-foot' });
    const fold = (name: string, ...content: Node[]) => {
      const box = el(document, 'details', {}, el(document, 'summary', {}, name), ...content);
      foot.append(box);
      return box;
    };
    fold(
      labels.description,
      el(
        document,
        'p',
        { class: 'mcf-description', id: `${prefix}-description` },
        figure.description,
      ),
    );
    const withData = this.views.filter(
      ({ view }) => view.data && view.compiled.source.type !== 'diagram',
    );
    if (withData.length || figure.model) {
      const body = el(document, 'div', { class: 'mcf-data' });
      const box = fold(labels.data, body);
      const update = () => {
        const tables = program.machine.within(DRAWING_OPERATIONS, () => [
          ...withData.flatMap(({ view }) => view.data!()),
          ...(figure.model ? this.modelTable() : []),
        ]);
        body.replaceChildren(...tables.map((table) => this.renderTable(table)));
      };
      box.addEventListener('toggle', () => box.open && this.guard(update));
      this.tables.push({ box, update });
    }
    const lists = this.views.filter(({ view }) => view.list);
    if (lists.length) {
      const body = el(document, 'div', { class: 'mcf-list' });
      const box = fold(labels.list, body);
      const update = () => body.replaceChildren(...lists.map(({ view }) => view.list!()));
      box.addEventListener('toggle', () => box.open && update());
      this.tables.push({ box, update });
    }
    if (this.original.some((node) => node.nodeType === 1))
      fold(
        labels.staticVersion,
        el(document, 'div', { class: 'mcf-static' }, ...this.original),
      ).classList.add('mcf-static-box');
    return foot;
  }

  private modelTable(): DataTable[] {
    const { program, labels, figure } = this;
    const { run } = program;
    if (!run?.points) return [];
    const heading = (name: string) => {
      const { label, unit } = program.describe(name);
      return {
        text: name === 't' && label === 'Time' ? labels.time : label,
        rich: true,
        ...(unit && { unit }),
      };
    };
    return [
      {
        caption: labels.model,
        head: ['t', ...figure.model!.state.map(({ id }) => id)].map(heading),
        rows: stops(run.points).map((n) => [
          formatNumber(n * run.step),
          ...Array.from({ length: run.width }, (_, k) =>
            formatNumber(run.states[n * run.width + k]!),
          ),
        ]),
      },
    ];
  }

  private renderTable({ caption, head, rows }: DataTable): HTMLElement {
    const { document } = this;
    return el(
      document,
      'div',
      { class: 'mcf-table-wrap', tabindex: 0, role: 'group', 'aria-label': caption },
      el(
        document,
        'table',
        { class: 'mcf-table' },
        el(document, 'caption', {}, caption),
        el(
          document,
          'thead',
          {},
          el(
            document,
            'tr',
            {},
            ...head.map(({ text, rich, unit }) => {
              const cell = el(document, 'th', { scope: 'col' });
              const name = el(document, 'span');
              if (rich) this.rich(name, text, true);
              else name.textContent = text;
              cell.append(name, ...(unit ? [` (${unit})`] : []));
              return cell;
            }),
          ),
        ),
        el(
          document,
          'tbody',
          {},
          ...rows.map((row) =>
            el(document, 'tr', {}, ...row.map((text) => el(document, 'td', {}, text))),
          ),
        ),
      ),
    );
  }

  // ---- changes

  private change(values: ParameterValues, by: 'hand' | 'host' = 'hand') {
    const now = this.program.parameters;
    const names = Object.keys(values).filter((name) => values[name] !== now[name]);
    if (!names.length) return;
    this.program.setParameters(values);
    this.after(by, ...names);
  }
  private after(by: 'hand' | 'host', ...names: string[]) {
    if (this.program.run?.status === 'limit') {
      this.fail(RUN_LIMIT);
      return;
    }
    for (const name of names) this.touched.add(name);
    this.redraw();
    const state: FigureState = { parameters: this.program.parameters, time: this.time, by };
    for (const listener of [...this.listeners]) listener(state);
    const view = this.document.defaultView!;
    view.clearTimeout(this.settle);
    if (by === 'hand') this.settle = view.setTimeout(() => this.settled(), 700);
    else this.touched.clear();
  }
  /** After a pause in the changes: tell the new values once and refresh open tables. */
  private settled() {
    if (this.destroyed) return;
    if (this.clock?.playing) {
      this.settle = this.document.defaultView!.setTimeout(() => this.settled(), 700);
      return;
    }
    const parts = this.controls
      .filter(({ parameter }) => this.touched.has(parameter.id))
      .map((control) => fill(this.labels.equals, { name: control.name, value: control.spoken }));
    if (this.touched.has('t') && this.clock) parts.push(this.clock.spoken);
    this.touched.clear();
    for (const { name, output } of this.readouts)
      parts.push(
        fill(this.labels.equals, { name, value: output.parentElement!.textContent ?? '' }),
      );
    this.announce(parts.join('. '));
    for (const { box, update } of this.tables) if (box.open) this.guard(update);
  }
  private announce(text: string) {
    this.live.textContent = text;
  }

  private redraw() {
    if (this.frame || this.destroyed) return;
    this.frame = this.document.defaultView!.requestAnimationFrame(() => {
      this.frame = 0;
      if (this.destroyed) return;
      this.guard(() => this.render());
    });
  }
  private guard(action: () => void) {
    try {
      action();
    } catch (error) {
      this.fail(error);
    }
  }
  private render() {
    this.program.machine.within(DRAWING_OPERATIONS, () => this.drawAll());
  }
  private drawAll() {
    const { program } = this;
    this.measure.read(this.viewsBox);
    for (const { view, holder } of this.views) {
      const width = holder.clientWidth;
      if (width > 0) view.draw(width);
    }
    const values = program.parameters;
    for (const control of this.controls) control.show(values[control.parameter.id]!);
    for (const { output, read } of this.readouts) {
      const value = read();
      const text = Number.isFinite(value) ? formatNumber(value) : this.labels.undefined;
      if (output.textContent !== text) output.textContent = text;
      output.classList.toggle('mcf-undefined', !Number.isFinite(value));
    }
    this.clock?.show();
    this.notice.toggleAttribute('hidden', !program.limit);
    this.movePopover();
  }

  /** Something broke after mounting: go back to the static content. */
  private fail(error: unknown) {
    if (this.destroyed) return;
    this.destroy();
    this.inner = failed(this.element, this.original, this.figure, this.options, this.labels, error);
    this.interactive = false;
  }

  // ---- explanations of marks

  private toggle(view: View, key: string, name: string, source: string) {
    if (this.popover?.view === view && this.popover.key === key) {
      this.closePopover(true);
      return;
    }
    this.closePopover(false);
    const { document, labels } = this;
    const body = el(document, 'div', { class: 'mcf-popover-body' });
    this.rich(body, source, false);
    const close = el(
      document,
      'button',
      { type: 'button', class: 'mcf-button mcf-icon mcf-close', 'aria-label': labels.close },
      '×',
    );
    const element = el(
      document,
      'div',
      { class: 'mcf-popover', role: 'dialog', 'aria-label': name, tabindex: -1 },
      close,
      body,
    );
    close.addEventListener('click', () => this.closePopover(true));
    this.popover = { view, key, element };
    view.element.after(element);
    this.program.machine.limit = null;
    this.guard(() => this.render());
    element.focus({ preventScroll: true });
  }
  private closePopover(focus: boolean) {
    const { popover } = this;
    if (!popover) return;
    popover.element.remove();
    this.popover = null;
    this.guard(() => this.render());
    if (focus) this.part(popover.view, popover.key)?.focus({ preventScroll: true });
  }
  private part = (view: View, key: string) =>
    [...view.element.querySelectorAll<SVGElement>('[data-key]')].find(
      (node) => node.getAttribute('data-key') === key && node.hasAttribute('tabindex'),
    );
  private movePopover() {
    if (!this.popover) return;
    const { view, key, element } = this.popover;
    const holder = view.element.parentElement!;
    const signs = view.element.querySelectorAll('.mcf-sign');
    const anchor =
      [...signs].find((sign) => sign.getAttribute('data-for') === key) ?? this.part(view, key);
    if (!anchor) {
      // The mark does not exist at these values.
      element.remove();
      this.popover = null;
      return;
    }
    const outer = holder.getBoundingClientRect();
    const box = anchor.getBoundingClientRect();
    const width = Math.min(320, outer.width);
    const left = box.left - outer.left + box.width / 2 - width / 2;
    element.style.setProperty('width', `${width}px`);
    element.style.setProperty('left', `${Math.max(0, Math.min(outer.width - width, left))}px`);
    const top = Math.max(0, Math.min(outer.height, box.bottom - outer.top) + 8);
    element.style.setProperty('top', `${top}px`);
  }

  // ---- the handle

  private get time(): number | null {
    const { run, cursor } = this.program;
    return run?.points ? cursor * run.step : null;
  }
  getParameters(): ParameterValues {
    return this.program.parameters;
  }
  setParameters(values: ParameterValues): void {
    if (this.interactive) this.change(accepted(this.figure, values), 'host');
  }
  getObservations(): ObservationValue[] {
    return this.program.observations.map(({ label, unit, read }) => ({
      label,
      ...(unit !== undefined && { unit }),
      value: toValue('number', read()) as number | null,
    }));
  }
  evaluate(expression: string | number | boolean, at: 'cursor' | 'end' = 'cursor'): Value {
    const { type, evaluate } = this.program.expression(expression);
    if (at === 'cursor' || !this.program.run) return toValue(type, evaluate());
    const { cursor, run } = this.program;
    this.program.seek(run.points - 1);
    try {
      return toValue(type, evaluate());
    } finally {
      this.program.seek(cursor);
    }
  }
  onChange(listener: (state: FigureState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  reset(): void {
    if (this.interactive) this.restart('host');
  }
  private restart(by: 'hand' | 'host') {
    this.clock?.pause();
    this.program.reset();
    for (const { view } of this.views) view.reset?.();
    this.closePopover(false);
    this.after(by, ...this.controls.map(({ parameter }) => parameter.id));
  }
  destroy(): void {
    if (this.destroyed) {
      this.inner?.destroy();
      return;
    }
    this.destroyed = true;
    this.clock?.pause();
    this.observer?.disconnect();
    const view = this.document.defaultView!;
    view.cancelAnimationFrame(this.frame);
    view.clearTimeout(this.settle);
    this.listeners.clear();
    this.element.replaceChildren(...this.original);
  }
}
