/**
 * Figures as computations (Sections 28 to 30): names, definitions, datasets, the model run, and
 * the evaluated fields of marks. No DOM. The figure is expected to have the shape that
 * schemas/1.2/figure.schema.json describes; expression and reference faults are collected in
 * `problems` with the path of the field.
 */
import {
  compile,
  compileDefinition,
  ExpressionError,
  Machine,
  parseExpression,
  Scope,
  type Compiled,
  type DatasetValues,
  type Fn,
  type LimitReason,
  type ValueType,
} from './expression.js';
import { LIMITS } from './limits.js';
import type {
  FigureSource,
  MarkSource,
  ParameterSource,
  ParameterValues,
  RepeatSource,
  TimeSource,
  ViewSource,
} from './types.js';

export type Path = readonly (string | number)[];
export interface Problem {
  code: string;
  message: string;
  path: Path;
  reason?: string;
  start?: number;
  end?: number;
}

// ---------------------------------------------------------------------------- parameters

const range = ({ minimum = 0, maximum = 1 }: ParameterSource) => maximum - minimum;
export const stepOf = (parameter: ParameterSource): number =>
  parameter.step ?? range(parameter) / 100;

/** Whether a value has the right type and lies in range, or is one of the choices. */
export function acceptsValue(parameter: ParameterSource, value: unknown): boolean {
  if (parameter.type === 'boolean') return typeof value === 'boolean';
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  if (parameter.type === 'choice')
    return parameter.choices?.some((choice) => choice.value === value) ?? false;
  return value >= parameter.minimum! && value <= parameter.maximum!;
}

/** The settable value nearest to `value`, the lower of two equally near (Section 28.2). */
export function nearestSettable(parameter: ParameterSource, value: number): number {
  const { minimum, maximum } = parameter as { minimum: number; maximum: number };
  const step = stepOf(parameter);
  const near = Math.floor((value - minimum) / step);
  let best = maximum;
  const consider = (candidate: number) => {
    const gain = Math.abs(candidate - value) - Math.abs(best - value);
    if (gain < 0 || (gain === 0 && candidate < best)) best = candidate;
  };
  for (let k = Math.max(0, near - 1); k <= near + 2; k++) {
    const candidate = minimum + k * step;
    // A step that ends at the maximum up to rounding is the maximum.
    if (candidate < maximum - 1e-9 * (maximum - minimum)) consider(candidate);
  }
  consider(minimum);
  consider(Number(parameter.value));
  return best;
}
/** Whether an authored value counts as settable. */
export function isSettable(parameter: ParameterSource, value: number | boolean): boolean {
  if (!acceptsValue(parameter, value)) return false;
  if (typeof value === 'boolean' || parameter.type === 'choice') return true;
  return Math.abs(nearestSettable(parameter, value) - value) <= 1e-9 * range(parameter);
}
/** The neighbouring settable value in the direction of `sign`. */
export function stepValue(parameter: ParameterSource, value: number, sign: 1 | -1): number {
  const { minimum, maximum } = parameter as { minimum: number; maximum: number };
  const step = stepOf(parameter);
  const slack = 1e-9 * (maximum - minimum);
  const k = (value - minimum) / step;
  const grid = minimum + step * (sign > 0 ? Math.floor(k + 1e-9) + 1 : Math.ceil(k - 1e-9) - 1);
  const candidates = [grid, Number(parameter.value), sign > 0 ? maximum : minimum].filter(
    (candidate) =>
      sign * (candidate - value) > slack && candidate >= minimum && candidate <= maximum,
  );
  if (!candidates.length) return value;
  return sign > 0 ? Math.min(...candidates) : Math.max(...candidates);
}

// ------------------------------------------------------------------------------ datasets

export class DatasetError extends Error {}

/** Reads a packaged CSV file under the profile of Section 28.5. Throws `DatasetError`. */
export function parseCsv(text: string, columns: readonly string[]): (number | null)[][] {
  if (text.startsWith('\ufeff')) throw new DatasetError('The file starts with a byte-order mark.');
  if (text.includes('"')) throw new DatasetError('Quotation marks are not allowed in the file.');
  const lines = text.split(/\r?\n/);
  // Spaces and tabs around a field do not count, so a line of them is empty too.
  while (/^[ \t]*$/.test(lines.at(-1) ?? 'x')) lines.pop();
  if (!lines.length) throw new DatasetError('The file has no header line.');
  const split = (line: string) =>
    line.split(',').map((field) => field.replace(/^[ \t]+|[ \t]+$/g, ''));
  const header = split(lines[0]!);
  const positions = columns.map((column) => {
    const position = header.indexOf(column);
    if (position < 0) throw new DatasetError(`The header has no column “${column}”.`);
    if (header.indexOf(column, position + 1) >= 0)
      throw new DatasetError(`The header has the column “${column}” twice.`);
    return position;
  });
  return lines.slice(1).map((line, index) => {
    const fields = split(line);
    if (fields.length !== header.length)
      throw new DatasetError(
        `Line ${index + 2} has ${fields.length} fields; the header has ${header.length}.`,
      );
    return positions.map((position) => {
      const field = fields[position]!;
      if (field === '') return null;
      const value = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(field)
        ? Number(field)
        : NaN;
      if (!Number.isFinite(value))
        throw new DatasetError(`Line ${index + 2}: “${field}” is not a number.`);
      return value;
    });
  });
}

// --------------------------------------------------------------------------------- marks

/**
 * Numeric fields of every mark type. The fields in `inner` see the mark's own names: its
 * variable, `x` and `y`, or the columns of the dataset.
 */
const MARK_FIELDS: Record<string, { inner?: readonly string[]; outer?: readonly string[] }> = {
  function: { inner: ['expression'], outer: ['domain'] },
  parametric: { inner: ['x', 'y'], outer: ['domain'] },
  curve: { inner: ['x', 'y', 'z'], outer: ['domain'] },
  area: { inner: ['expression', 'to'], outer: ['domain'] },
  contour: { inner: ['expression'] },
  surface: { inner: ['expression'], outer: ['domain'] },
  vector_field: { inner: ['x', 'y'] },
  data: { inner: ['x', 'y'] },
  trajectory: { inner: ['x', 'y', 'z'] },
  point: { outer: ['x', 'y', 'z'] },
  segment: { outer: ['from', 'to'] },
  arrow: { outer: ['from', 'to'] },
  line: { outer: ['x', 'y', 'through', 'slope'] },
  polyline: { outer: ['points'] },
  polygon: { outer: ['points'] },
  circle: { outer: ['center', 'radius'] },
  ellipse: { outer: ['center', 'rx', 'ry', 'rotation'] },
  arc: { outer: ['center', 'radius', 'start', 'end'] },
  rectangle: { outer: ['from', 'to'] },
  angle: { outer: ['vertex', 'from', 'to'] },
  text: { outer: ['at'] },
  image: { outer: ['from', 'to'] },
};

export type Field = Fn | readonly Field[] | { readonly [name: string]: Field };
export type FieldValue = number | FieldValue[] | { [name: string]: FieldValue };
/** Evaluates a field; undefined entries are NaN. */
export function valueOf(field: Field): FieldValue {
  if (typeof field === 'function') return field();
  if (Array.isArray(field)) return field.map(valueOf);
  return Object.fromEntries(
    Object.entries(field as Record<string, Field>).map(([name, part]) => [name, valueOf(part)]),
  );
}

/** Stands in `uses` for `t` and the states. */
export const TIME = '@time';

/** Bounds of a `repeat` count only as integers up to 2^53, as in `sum`. */
const isIndex = (value: number) => Number.isInteger(value) && Math.abs(value) <= 2 ** 53;

export interface CompiledRepeat {
  slot: number;
  from: Fn;
  to: Fn;
}
export interface CompiledMark {
  source: MarkSource;
  /** The parameters that the mark depends on, and `TIME`. */
  uses: ReadonlySet<string>;
  repeat?: CompiledRepeat;
  when?: Fn;
  value?: Fn;
  fields: Record<string, Field>;
  /** Slots of the mark's own names, in order: the variable; `x`, `y`; or the columns. */
  slots: readonly number[];
  data?: DatasetValues;
}
export interface CompiledView {
  source: ViewSource;
  marks: CompiledMark[];
  /** Expressions of the columns of a `table` view and its rows. */
  columns: Fn[];
  repeat?: CompiledRepeat;
  components: { value?: Fn; closed?: Fn }[];
}
export interface CompiledObservation {
  label: string;
  unit?: string;
  read: Fn;
}

// ----------------------------------------------------------------------------------- run

export type RunStatus = 'complete' | 'stopped' | 'undefined' | 'limit';
export interface ModelRun {
  status: RunStatus;
  /** Number of points; point `n` is at `n * step`. */
  points: number;
  step: number;
  /** States of point `n` start at `n * width`. */
  states: Float64Array;
  width: number;
}

/** The number of steps of a grid, or `null` when it breaks the rule of Section 30.1. */
export function gridSteps({ end, step }: TimeSource): number | null {
  const steps = Math.round(end / step);
  return steps >= 1 && Math.abs(steps * step - end) <= 1e-9 * end ? steps : null;
}

// ------------------------------------------------------------------------------- program

export interface FigureOptions {
  /** Rows of datasets that have a `source`, by dataset name. */
  rows?: Readonly<Record<string, readonly (readonly (number | null)[])[]>>;
}

/** A compiled figure with current parameters and time cursor. */
export class FigureProgram {
  readonly problems: Problem[] = [];
  readonly views: CompiledView[] = [];
  readonly observations: CompiledObservation[] = [];
  readonly machine = new Machine();
  private readonly scope = new Scope(this.machine);
  private readonly initialScope = new Scope(this.machine);
  private readonly parameterSlots = new Map<string, number>();
  private readonly datasets = new Map<string, DatasetValues>();
  private readonly valueDefinitions: { read: Fn; path: Path }[] = [];
  /** Collects what the expressions of the mark being compiled refer to. */
  private used = new Set<string>();
  private readonly broken = new Set<string>();
  private readonly initial: Fn[] = [];
  private readonly advance: Fn[] = [];
  private readonly stateSlots: number[] = [];
  private timeSlot = -1;
  private stop: Fn | undefined;
  private continuous = false;
  private clock = 1;
  private parameterStamp = 1;
  private timeStamp = 1;
  private current: ModelRun | null = null;
  private wanted = 0;

  constructor(
    readonly figure: FigureSource,
    options: FigureOptions = {},
  ) {
    const { slots } = this.machine;
    for (const { id, columns, rows } of figure.datasets ?? []) {
      const data = { columns, rows: rows ?? options.rows?.[id] ?? [] };
      this.datasets.set(id, data);
      this.scope.declare(id, { kind: 'dataset', data });
      this.initialScope.declare(id, { kind: 'dataset', data });
    }
    for (const { id, type, value } of figure.parameters ?? []) {
      const slot = this.scope.variable(
        id,
        type === 'boolean' ? 'boolean' : 'number',
        new Set([id]),
      );
      this.initialScope.declare(id, this.scope.find(id)!);
      slots[slot] = Number(value);
      this.parameterSlots.set(id, slot);
    }
    if (figure.model) {
      const time = new Set([TIME]);
      this.timeSlot = this.scope.variable('t', 'number', time);
      for (const { id } of figure.model.state)
        this.stateSlots.push(this.scope.variable(id, 'number', time));
    }
    this.compileDefinitions();
    this.compileModel();
    figure.views.forEach((view, index) => this.views.push(this.compileView(view, index)));
    this.compileObservations();
    this.wanted = this.authoredCursor;
    if (!this.problems.length) this.setCursor(this.wanted);
  }

  // ---- compiling

  private fault(error: unknown, path: Path) {
    if (!(error instanceof ExpressionError)) throw error;
    // Not the consequence of a definition that is reported already.
    if (this.broken.has(error.detail['name'] ?? '')) return;
    this.problems.push({
      code: error.code,
      message: error.message,
      path,
      reason: error.reason,
      start: error.start,
      end: error.end,
    });
  }
  private build(source: unknown, scope: Scope, want: ValueType, path: Path): Fn {
    try {
      const { evaluate, uses } = compile(source as string | number | boolean, scope, want);
      for (const use of uses) this.used.add(use);
      return evaluate;
    } catch (error) {
      this.fault(error, path);
      return () => NaN;
    }
  }
  private field(source: unknown, scope: Scope, path: Path): Field {
    if (Array.isArray(source))
      return source.map((part, index) => this.field(part, scope, [...path, index]));
    if (source && typeof source === 'object')
      return Object.fromEntries(
        Object.entries(source).map(([name, part]) => [
          name,
          this.field(part, scope, [...path, name]),
        ]),
      );
    return this.build(source, scope, 'number', path);
  }

  private compileDefinitions() {
    (this.figure.definitions ?? []).forEach((definition, index) => {
      const path = ['definitions', index, 'expression'];
      try {
        const entry = compileDefinition(definition, this.scope, (read, uses) => {
          const timeDependent = uses.has(TIME);
          let stamp = 0;
          let value = NaN;
          return () => {
            const now = timeDependent ? this.timeStamp : this.parameterStamp;
            if (stamp !== now) {
              value = read();
              stamp = now;
            }
            return value;
          };
        });
        this.scope.declare(definition.id, entry);
        if (entry.kind === 'value') this.valueDefinitions.push({ read: entry.read, path });
        if (!entry.uses.has(TIME)) this.initialScope.declare(definition.id, entry);
      } catch (error) {
        this.fault(error, path);
        this.broken.add(definition.id);
      }
    });
  }

  private compileModel() {
    const { model } = this.figure;
    if (!model) return;
    this.continuous = model.state[0]?.rate !== undefined;
    model.state.forEach((state, index) => {
      const path = ['model', 'state', index];
      this.initial.push(
        this.build(state.initial, this.initialScope, 'number', [...path, 'initial']),
      );
      const key = this.continuous ? 'rate' : 'next';
      this.advance.push(this.build(state[key], this.scope, 'number', [...path, key]));
    });
    if (model.stop !== undefined)
      this.stop = this.build(model.stop, this.scope, 'boolean', ['model', 'stop']);
  }

  private compileRepeat(repeat: RepeatSource, path: Path): [CompiledRepeat, Scope] {
    const scope = this.scope.child();
    return [
      {
        from: this.build(repeat.from, this.scope, 'number', [...path, 'repeat', 'from']),
        to: this.build(repeat.to, this.scope, 'number', [...path, 'repeat', 'to']),
        slot: scope.variable(repeat.index),
      },
      scope,
    ];
  }

  private compileMark(source: MarkSource, path: Path): CompiledMark {
    const uses = (this.used = new Set<string>());
    if (source.type === 'trajectory') uses.add(TIME);
    const mark: CompiledMark = { source, uses, fields: {}, slots: [] };
    let outer = this.scope;
    if (source.repeat) [mark.repeat, outer] = this.compileRepeat(source.repeat, path);
    if (source.when !== undefined)
      mark.when = this.build(source.when, outer, 'boolean', [...path, 'when']);
    if (source.value !== undefined)
      mark.value = this.build(source.value, outer, 'number', [...path, 'value']);
    let names: readonly string[] = [];
    if (source.type === 'function' || source.type === 'area') names = [source.variable ?? 'x'];
    else if (source.type === 'parametric' || source.type === 'curve') names = [source.variable!];
    else if (['contour', 'vector_field', 'surface'].includes(source.type)) names = ['x', 'y'];
    else if (source.type === 'data') {
      mark.data = this.datasets.get(source.dataset!);
      if (!mark.data) {
        this.problems.push({
          code: 'MCF_FIGURE_REFERENCE_UNRESOLVED',
          message: `There is no dataset “${source.dataset}”.`,
          path: [...path, 'dataset'],
        });
        return mark;
      }
      names = mark.data.columns;
    }
    const inner = names.length ? outer.child() : outer;
    mark.slots = names.map((name) => inner.variable(name));
    const kinds = MARK_FIELDS[source.type] ?? {};
    for (const [list, scope] of [
      [kinds.inner, inner],
      [kinds.outer, outer],
    ] as const)
      for (const name of list ?? [])
        if (source[name] !== undefined)
          mark.fields[name] = this.field(source[name], scope, [...path, name]);
    return mark;
  }

  private compileView(source: ViewSource, index: number): CompiledView {
    const path = ['views', index];
    const view: CompiledView = { source, marks: [], columns: [], components: [] };
    if ('marks' in source)
      view.marks = source.marks.map((mark, k) => this.compileMark(mark, [...path, 'marks', k]));
    else if (source.type === 'table') {
      const [repeat, scope] = this.compileRepeat(source.repeat, path);
      view.repeat = repeat;
      view.columns = source.columns.map((column, k) =>
        this.build(column.expression, scope, 'number', [...path, 'columns', k, 'expression']),
      );
    } else if (source.type === 'circuit')
      view.components = source.components.map(({ value, closed }, k) => {
        const at = [...path, 'components', k];
        return {
          ...(value !== undefined && {
            value: this.build(value, this.scope, 'number', [...at, 'value']),
          }),
          ...(closed !== undefined && {
            closed: this.build(closed, this.scope, 'boolean', [...at, 'closed']),
          }),
        };
      });
    return view;
  }

  private compileObservations() {
    (this.figure.observations ?? []).forEach((source, index) => {
      if (typeof source !== 'string') {
        this.observations.push({
          label: source.label,
          ...(source.unit !== undefined && { unit: source.unit }),
          read: this.build(source.expression, this.scope, 'number', [
            'observations',
            index,
            'expression',
          ]),
        });
        return;
      }
      const entry = this.scope.find(source);
      if (entry?.kind !== 'value' || entry.type !== 'number') {
        if (!this.broken.has(source))
          this.problems.push({
            code: 'MCF_FIGURE_REFERENCE_UNRESOLVED',
            message: `“${source}” is not a number of this figure.`,
            path: ['observations', index],
          });
        return;
      }
      const { label, unit } = this.describe(source);
      this.observations.push({ label, ...(unit !== undefined && { unit }), read: entry.read });
    });
  }

  /** Label and unit of a parameter, definition, state, or `t`. */
  describe(name: string): { label: string; unit?: string } {
    const { parameters, definitions, model } = this.figure;
    const found =
      parameters?.find(({ id }) => id === name) ??
      definitions?.find(({ id }) => id === name) ??
      model?.state.find(({ id }) => id === name) ??
      (model && name === 't' ? model.time : undefined);
    const label = found?.label ?? (model && name === 't' ? 'Time' : name);
    return { label, ...(found?.unit !== undefined && { unit: found.unit }) };
  }

  /**
   * Compiles an expression that sees what the observations see: a check of a `manipulative`
   * question or a column of an `observation` question. Throws `ExpressionError`.
   */
  expression(source: string | number | boolean, want?: ValueType): Compiled {
    return compile(typeof source === 'string' ? parseExpression(source) : source, this.scope, want);
  }

  // ---- state

  get parameters(): ParameterValues {
    const { slots } = this.machine;
    return Object.fromEntries(
      (this.figure.parameters ?? []).map(({ id, type }) => {
        const value = slots[this.parameterSlots.get(id)!]!;
        return [id, type === 'boolean' ? value !== 0 : value];
      }),
    );
  }
  /** Sets values as given; use `nearestSettable` first for input by hand. */
  setParameters(values: Readonly<ParameterValues>): void {
    for (const [name, value] of Object.entries(values)) {
      const slot = this.parameterSlots.get(name);
      if (slot !== undefined) this.machine.slots[slot] = Number(value);
    }
    this.parameterStamp = this.timeStamp = ++this.clock;
    this.machine.limit = null;
    this.current = null;
    this.setCursor(this.wanted);
  }
  /** Returns all parameters and the cursor to the authored state. */
  reset(): void {
    this.wanted = this.authoredCursor;
    this.setParameters(
      Object.fromEntries((this.figure.parameters ?? []).map(({ id, value }) => [id, value])),
    );
  }
  /** Changes whenever parameters, `t`, or states got new values by `setParameters` or `setCursor`. */
  get stamp(): string {
    return `${this.parameterStamp}/${this.cursor}`;
  }
  /** Set while the figure showed a result that a limit cut off. */
  get limit(): LimitReason | null {
    return this.machine.limit;
  }

  get authoredCursor(): number {
    const time = this.figure.model?.time;
    return time ? Math.round((time.cursor ?? 0) / time.step) : 0;
  }
  /** The run for the current parameters; `null` without a model. */
  get run(): ModelRun | null {
    if (!this.figure.model) return null;
    if (!this.current) {
      this.current = this.compute();
      this.setCursor(this.wanted);
    }
    return this.current;
  }
  /** The grid point that the views show, -1 when the run has no points. */
  get cursor(): number {
    return this.run ? Math.min(this.wanted, this.run.points - 1) : 0;
  }
  /** Moves the time cursor to a grid point; `Infinity` is the end state. */
  setCursor(point: number): void {
    this.wanted = Math.max(0, point);
    if (!this.figure.model) return;
    this.seek(this.cursor);
  }
  /** Gives `t` and the states their values at a point of the run, for `trajectory` marks. */
  seek(point: number): void {
    const { run } = this;
    if (!run) return;
    const { slots } = this.machine;
    this.machine.charge(1);
    const known = point >= 0 && point < run.points;
    slots[this.timeSlot] = known ? point * run.step : NaN;
    for (let k = 0; k < run.width; k++)
      slots[this.stateSlots[k]!] = known ? run.states[point * run.width + k]! : NaN;
    this.timeStamp = ++this.clock;
  }

  private setState(time: number, values: ArrayLike<number>) {
    const { slots } = this.machine;
    slots[this.timeSlot] = time;
    for (let k = 0; k < values.length; k++) slots[this.stateSlots[k]!] = values[k]!;
    this.timeStamp = ++this.clock;
  }

  /** Section 30.2. */
  private compute(): ModelRun {
    const { machine, advance, stop } = this;
    const { time } = this.figure.model!;
    const h = time.step;
    const last = Math.min(gridSteps(time) ?? 0, LIMITS.time_steps);
    const width = advance.length;
    const states = new Float64Array((last + 1) * width);
    const spent = machine.total;
    const finish = (status: RunStatus, points: number): ModelRun => ({
      status,
      points,
      step: h,
      states,
      width,
    });
    let y = Float64Array.from(this.initial, (read) => read());
    const next = new Float64Array(width);
    const stage = new Float64Array(width);
    const k1 = new Float64Array(width);
    const k2 = new Float64Array(width);
    const k3 = new Float64Array(width);
    const k4 = new Float64Array(width);
    const defined = (values: Float64Array) => values.every((value) => value - value === 0);
    /** Values of all rates or next states; false when one is undefined. */
    const slope = (t: number, at: Float64Array, out: Float64Array) => {
      if (!defined(at)) return false;
      this.setState(t, at);
      for (let i = 0; i < width; i++) out[i] = advance[i]!();
      return defined(out);
    };
    const between = (slopes: Float64Array, factor: number) => {
      for (let i = 0; i < width; i++) stage[i] = y[i]! + factor * slopes[i]!;
      return stage;
    };
    for (let n = 0; ; n++) {
      if (!defined(y)) return finish('undefined', n);
      states.set(y, n * width);
      const t = n * h;
      if (stop) {
        this.setState(t, y);
        if (stop()) return finish('stopped', n + 1);
      }
      if (n === last) return finish('complete', n + 1);
      let known: boolean;
      if (this.continuous) {
        known =
          slope(t, y, k1) &&
          slope(t + h / 2, between(k1, h / 2), k2) &&
          slope(t + h / 2, between(k2, h / 2), k3) &&
          slope(t + h, between(k3, h), k4);
        if (known)
          for (let i = 0; i < width; i++)
            next[i] = y[i]! + (h / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!);
      } else known = slope(t, y, next);
      if (machine.total - spent > LIMITS.run_operations) return finish('limit', 0);
      if (!known) return finish('undefined', n + 1);
      y = next.slice();
    }
  }

  // ---- repeated copies

  /** Calls `visit` for every value of the index; false when a limit or a fraction forbids it. */
  repeat({ from, to, slot }: CompiledRepeat, visit: (index: number) => void): boolean {
    const first = from();
    const last = to();
    if (!isIndex(first) || !isIndex(last)) return true;
    if (last - first + 1 > LIMITS.repeat_copies) {
      this.machine.limit = 'terms';
      return false;
    }
    const copies = last - first + 1;
    for (let n = 0; n < copies; n++) {
      this.machine.charge(1);
      this.machine.slots[slot] = first + n;
      visit(first + n);
    }
    return true;
  }
  /** Calls `visit` for every copy of a mark that exists now. */
  copies(mark: CompiledMark, visit: (index: number | null) => void): boolean {
    const one = (index: number | null) => {
      if (!mark.when || mark.when()) visit(index);
    };
    if (mark.repeat) return this.repeat(mark.repeat, one);
    one(null);
    return true;
  }
  /** Gives the mark's own names their values, for the fields that use them. */
  bind({ slots }: CompiledMark, values: ArrayLike<number | null>): void {
    this.machine.charge(1);
    for (let k = 0; k < slots.length; k++) this.machine.slots[slots[k]!] = values[k] ?? NaN;
  }

  // ---- initial evaluation

  /** Faults that show only when the authored state is evaluated (Section 37.1, stage 6). */
  checkInitial(): Problem[] {
    if (this.problems.length) return [];
    const found: Problem[] = [];
    const limit = (message: string, path: Path) =>
      found.push({ code: 'MCF_FIGURE_LIMIT_EXCEEDED', message, path });
    /** Runs `action` and reports a limit that it hit. */
    const watch = (path: Path, action: () => void) => {
      this.machine.limit = null;
      action();
      if (this.machine.limit)
        limit(
          this.machine.limit === 'terms'
            ? 'A sum, product, or repeat has too many terms.'
            : 'Evaluating the expression takes too many operations.',
          path,
        );
    };
    this.reset();
    const { run } = this;
    if (run?.status === 'limit')
      return [
        {
          code: 'MCF_FIGURE_LIMIT_EXCEEDED',
          message: `The run takes more than ${LIMITS.run_operations} operations.`,
          path: ['model'],
        },
      ];
    if (run && run.points === 0)
      return [
        {
          code: 'MCF_MODEL_INVALID',
          message: 'A state is undefined at the start with the authored parameter values.',
          path: ['model', 'state'],
        },
      ];
    // Definitions are cached, so they are evaluated here afresh.
    this.parameterStamp = this.timeStamp = ++this.clock;
    for (const { read, path } of this.valueDefinitions) watch(path, read);
    this.observations.forEach(({ read }, index) => watch(['observations', index], read));
    this.views.forEach((view, index) => {
      let copies = 0;
      const count = (repeat: CompiledRepeat, path: Path) =>
        watch(path, () => this.repeat(repeat, () => copies++));
      if (view.repeat) count(view.repeat, ['views', index, 'repeat']);
      view.marks.forEach(({ repeat }, k) => {
        if (repeat) count(repeat, ['views', index, 'marks', k, 'repeat']);
        else copies++;
      });
      if (view.marks.length && copies > LIMITS.view_copies)
        limit(`The view draws more than ${LIMITS.view_copies} copies of marks.`, ['views', index]);
    });
    this.machine.limit = null;
    return found;
  }
}

// ------------------------------------------------------------------------------ features

/** Section 33.1. `questions` includes the checks of steps and the questions of used banks. */
export function featuresOf(blocks: {
  questions?: readonly { type: string; feedback_cases?: unknown }[];
  figures?: readonly FigureSource[];
  steps?: readonly unknown[];
}): { question_types: string[]; features: string[] } {
  const types = new Set<string>();
  const features = new Set<string>();
  for (const question of blocks.questions ?? []) {
    types.add(question.type);
    if (question.feedback_cases !== undefined) features.add('feedback_cases');
  }
  for (const figure of blocks.figures ?? []) {
    features.add('figure');
    if (figure.model) features.add('figure.model');
    if (figure.datasets) features.add('figure.data');
    for (const { type } of figure.views) features.add(`figure.${type}`);
  }
  if (blocks.steps?.length) features.add('steps');
  return { question_types: [...types].sort(), features: [...features].sort() };
}
