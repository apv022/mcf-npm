/** `plot` and `diagram` views (Section 29.1). */
import { decimalsOf, formatFixed, formatNumber, multiples, niceStep } from './format.js';
import { labelText, parseLabel, type Run } from './label.js';
import { fill } from './labels.js';
import { LIMITS } from './limits.js';
import {
  nearestSettable,
  stepValue,
  TIME,
  valueOf,
  type CompiledMark,
  type CompiledView,
  type ModelRun,
} from './model.js';
import { around, Placer, round, spans, withValue, type Box } from './place.js';
import {
  along,
  bound,
  clipSegment,
  contour,
  pathOf,
  trace,
  type Line,
  type Pixel,
} from './trace.js';
import type { AxisSource, MarkSource, ParameterSource } from './types.js';
import { h, s, Surface, type V } from './vdom.js';
import { plainStart, type DataTable, type View, type ViewContext } from './view.js';

export interface Axis extends AxisSource {
  log: boolean;
}
interface LabelRequest {
  key: string;
  runs: Run[];
  strong: boolean;
  /** Top left corners for a box of this size, the best one first. */
  at: (w: number, h: number) => [number, number][];
  /** May be left out when there is no room. */
  optional?: boolean;
  small?: boolean;
  /** Classes that give the name the colour of its line. */
  look?: string;
  /** The mark's `data-key`, when a click on the label opens an explanation. */
  opens?: string;
}
/** Size of the sign for an explanation, relative to the text. */
const SIGN = 1.15;
/** The drawing of one mark at one state. */
interface Piece {
  shapes: V[];
  dots: number[];
  labels: LabelRequest[];
  handles: V[];
  legend: { key: string; swatch: V[]; runs: Run[]; opens?: string }[];
  boxes: Box[];
  /** Points on the last outline, for the sign of an explanation. */
  outline: Line;
}

/** Curves are named in the legend; other marks carry their name. */
const IN_LEGEND = new Set([
  'function',
  'parametric',
  'area',
  'trajectory',
  'data',
  'contour',
  'vector_field',
]);
const TAU = 2 * Math.PI;

export class PlaneView implements View {
  readonly element: HTMLElement;
  private readonly svg: SVGSVGElement;
  private readonly surface: Surface;
  private readonly legend: Surface;
  private readonly placer = new Placer();
  private readonly pieces: { signature: string; piece: Piece }[] = [];
  private readonly runs = new Map<number, { run: ModelRun; frame: string; values: Float64Array }>();
  private readonly plot: boolean;
  private readonly x: Axis;
  private readonly y: Axis;
  // The area for marks, in pixels.
  private left = 0;
  private top = 0;
  private width = 0;
  private height = 0;
  private frame = '';

  constructor(
    private readonly context: ViewContext,
    readonly compiled: CompiledView,
    private readonly index: number,
  ) {
    const { document, labels } = context;
    const source = compiled.source;
    if (source.type === 'plot') {
      this.x = { ...source.x, log: source.x.scale === 'log' };
      this.y = { ...source.y, log: source.y.scale === 'log' };
    } else if (source.type === 'diagram') {
      const axis = ([minimum, maximum]: readonly [number, number]): Axis => ({
        minimum,
        maximum,
        log: false,
      });
      this.x = axis(source.extent.x);
      this.y = axis(source.extent.y);
    } else throw new Error('not a plane view');
    this.plot = source.type === 'plot';
    this.element = document.createElement('div');
    this.element.className = 'mcf-drawing';
    const list = document.createElement('ul');
    list.className = 'mcf-legend';
    list.setAttribute('aria-label', labels.legend);
    this.legend = new Surface(list);
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', `mcf-svg mcf-${source.type}`);
    this.surface = new Surface(this.svg);
    this.element.append(list, this.svg);
    this.listen();
  }

  // ---- scales

  private scale(axis: Axis, value: number): number {
    if (!axis.log) return (value - axis.minimum) / (axis.maximum - axis.minimum);
    return value > 0 ? Math.log(value / axis.minimum) / Math.log(axis.maximum / axis.minimum) : NaN;
  }
  private unscale(axis: Axis, share: number): number {
    return axis.log
      ? axis.minimum * (axis.maximum / axis.minimum) ** share
      : axis.minimum + (axis.maximum - axis.minimum) * share;
  }
  private px = (value: number) => this.left + this.scale(this.x, value) * this.width;
  private py = (value: number) => this.top + (1 - this.scale(this.y, value)) * this.height;
  private pixel = ([x, y]: readonly number[]): Pixel => [this.px(x!), this.py(y!)];

  private layout(available: number): V[] {
    const { measure } = this.context;
    const size = measure.size;
    const spanX = this.x.maximum - this.x.minimum;
    const spanY = this.y.maximum - this.y.minimum;
    const tall = Math.min(460, Math.max(260, available * 0.9));
    if (!this.plot) {
      this.left = 0;
      this.top = 0;
      this.width = available;
      this.height = (available * spanY) / spanX;
      if (this.height > tall) {
        this.height = tall;
        this.width = Math.max(120, (tall * spanX) / spanY);
        // Keep both units equally long when the width hits its lower bound.
        this.height = (this.width * spanY) / spanX;
      }
      return [];
    }
    const equal = this.compiled.source.type === 'plot' && this.compiled.source.aspect === 'equal';
    let height = Math.min(380, Math.max(210, available * 0.58));
    let ticksY = this.ticks(this.y, height / (size * 2.6));
    const left = Math.max(...ticksY.map(({ runs }) => measure.runs(runs) * 0.92), size) + 10;
    const right = 14;
    let width = available - left - right;
    if (equal) {
      height = (width * spanY) / spanX;
      if (height > tall) {
        height = tall;
        width = (tall * spanX) / spanY;
      }
      ticksY = this.ticks(this.y, height / (size * 2.6));
    }
    const nameX = this.axisName(this.x);
    const nameY = this.axisName(this.y);
    this.left = left;
    this.top = nameY.length ? size * 1.9 : size * 0.8;
    this.width = width;
    this.height = height;
    return this.drawAxes(ticksY, nameX, nameY);
  }

  private axisName({ label, unit }: Axis): Run[] {
    const runs = label ? parseLabel(label) : [];
    if (unit) runs.push({ text: label ? ` (${unit})` : unit, script: 'base' });
    return runs;
  }

  private ticks(axis: Axis, count: number): { value: number; runs: Run[] }[] {
    const { minimum, maximum, ticks } = axis;
    const plain = (text: string): Run[] => [{ text, script: 'base' }];
    if (Array.isArray(ticks))
      return (ticks as { value: number; label: string }[])
        .filter(({ value }) => value >= minimum && value <= maximum)
        .map(({ value, label }) => ({ value, runs: parseLabel(label) }));
    if (axis.log) {
      const decades = Math.log10(maximum / minimum);
      const result: { value: number; runs: Run[] }[] = [];
      const every = Math.max(1, Math.ceil(decades / Math.max(2, count)));
      const factors = decades < 1 ? [1, 2, 3, 4, 5, 6, 7, 8, 9] : decades <= 2 ? [1, 2, 5] : [1];
      for (
        let power = Math.floor(Math.log10(minimum) + 1e-9);
        power <= Math.log10(maximum) + 1e-9;
        power++
      )
        for (const factor of factors) {
          const value = factor * 10 ** power;
          if (value < minimum * (1 - 1e-9) || value > maximum * (1 + 1e-9)) continue;
          const large = power < -3 || power > 4;
          result.push({
            value,
            runs:
              power % every
                ? []
                : large
                  ? [
                      { text: factor === 1 ? '10' : `${factor}·10`, script: 'base' },
                      { text: String(power).replace('-', '−'), script: 'sup' },
                    ]
                  : plain(formatNumber(value)),
          });
        }
      return result;
    }
    const step = typeof ticks === 'number' ? ticks : niceStep(maximum - minimum, count);
    const values = multiples(minimum, maximum, step);
    const huge = Math.max(Math.abs(minimum), Math.abs(maximum)) >= 1e5 || step < 1e-4;
    const decimals = decimalsOf(step);
    return values.map((value) => ({
      value,
      runs: plain(huge ? formatNumber(value) : formatFixed(value, decimals)),
    }));
  }

  private drawAxes(ticksY: { value: number; runs: Run[] }[], nameX: Run[], nameY: Run[]): V[] {
    const { measure } = this.context;
    const size = measure.size;
    const { left, top, width, height } = this;
    const small = size * 0.92;
    const bottom = top + height;
    const right = left + width;
    const grid: V[] = [];
    const text: V[] = [];
    const ticksX = this.ticks(this.x, width / (size * 5));
    const line = (x1: number, y1: number, x2: number, y2: number, kind: string) =>
      s('line', { x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2), class: kind });
    let free = -Infinity;
    for (const { value, runs } of ticksX) {
      const x = this.px(value);
      const zero = value === 0 && !this.x.log;
      if (this.x.grid !== false) grid.push(line(x, top, x, bottom, zero ? 'mcf-zero' : 'mcf-grid'));
      grid.push(line(x, bottom, x, bottom + 4, 'mcf-axis'));
      const w = measure.runs(runs) * 0.92;
      if (!runs.length || x - w / 2 < free) continue;
      free = x + w / 2 + size * 0.5;
      text.push(
        s(
          'text',
          {
            x: round(Math.min(x, right + 12 - w / 2)),
            y: round(bottom + 6 + small),
            class: 'mcf-tick',
            'text-anchor': 'middle',
          },
          ...spans(runs, small),
        ),
      );
    }
    let ceiling = Infinity;
    for (const { value, runs } of ticksY) {
      const y = this.py(value);
      const zero = value === 0 && !this.y.log;
      if (this.y.grid !== false) grid.push(line(left, y, right, y, zero ? 'mcf-zero' : 'mcf-grid'));
      grid.push(line(left - 4, y, left, y, 'mcf-axis'));
      if (!runs.length || y > ceiling) continue;
      ceiling = y - size * 1.1;
      text.push(
        s(
          'text',
          {
            x: round(left - 8),
            y: round(y + small * 0.35),
            class: 'mcf-tick',
            'text-anchor': 'end',
          },
          ...spans(runs, small),
        ),
      );
    }
    grid.push(
      line(left, top, left, bottom, 'mcf-axis'),
      line(left, bottom, right, bottom, 'mcf-axis'),
    );
    const names: V[] = [];
    if (nameX.length)
      names.push(
        s(
          'text',
          {
            x: round(right),
            y: round(bottom + 8 + small * 2.2),
            class: 'mcf-axis-name',
            'text-anchor': 'end',
          },
          ...spans(nameX, size),
          s('tspan', {}, ' →'),
        ),
      );
    if (nameY.length)
      names.push(
        s(
          'text',
          { x: 2, y: round(size), class: 'mcf-axis-name' },
          s('tspan', {}, '↑ '),
          ...spans(nameY, size),
        ),
      );
    return [
      s('g', { 'aria-hidden': 'true' }, ...grid, ...text),
      s('g', { class: 'mcf-names' }, ...names),
    ];
  }

  // ---- drawing

  draw(available: number): void {
    const { program, measure } = this.context;
    const size = measure.size;
    const axes = this.layout(available);
    const total = {
      w: this.plot ? available : this.width,
      h: this.plot
        ? this.top + this.height + size * (this.axisName(this.x).length ? 2.9 : 1.6)
        : this.height,
    };
    this.frame = [this.left, this.top, this.width, this.height, size].map(round).join();
    // Copies are counted over the whole view; what goes beyond the limit is not drawn.
    let copies = 0;
    const pieces = this.compiled.marks.map((mark, k): Piece => {
      if (copies > LIMITS.view_copies) return EMPTY;
      const signature = this.signature(mark, k);
      const known = this.pieces[k];
      if (!signature || known?.signature !== signature)
        this.pieces[k] = { signature, piece: this.build(mark, k) };
      const { piece } = this.pieces[k]!;
      copies += piece.shapes.length;
      return piece;
    });
    if (copies > LIMITS.view_copies) program.machine.limit = 'terms';
    const { placer } = this;
    placer.begin({
      x: this.left + 2,
      y: this.top + 2,
      w: this.width - 4,
      h: this.height - 4,
    });
    for (const piece of pieces) {
      placer.avoid(piece.dots);
      piece.boxes.forEach((box) => placer.take(box));
    }
    const requests = pieces.flatMap(({ labels }) => labels);
    const texts: V[] = [];
    for (const request of [
      ...requests.filter(({ optional }) => !optional),
      ...requests.filter(({ optional }) => optional),
    ]) {
      const factor = request.small ? 0.85 : 1;
      const name = measure.runs(request.runs, request.strong) * factor;
      const sign = request.opens ? size * SIGN : 0;
      const gap = name && sign ? size * 0.35 : 0;
      const w = name + gap + sign;
      const tall = size * 1.25 * factor;
      const box = placer.place(request.key, w, tall, request.at(w, tall), request.optional);
      if (!box) continue;
      if (name)
        texts.push(
          s(
            'text',
            {
              x: round(box.x),
              y: round(box.y + tall * 0.78),
              class: `mcf-label${request.strong ? ' mcf-label-strong' : ''}${request.small ? ' mcf-label-small' : ''}${request.opens ? ' mcf-opens' : ''}${request.look ?? ''}`,
              ...(request.opens && { 'data-for': request.opens }),
            },
            ...spans(request.runs, size * factor),
          ),
        );
      if (request.opens)
        texts.push(signOf(box.x + name + gap + sign / 2, box.y + tall / 2, size, request.opens));
    }
    this.svg.setAttribute('viewBox', `0 0 ${round(total.w)} ${round(total.h)}`);
    this.svg.setAttribute('width', String(round(total.w)));
    this.svg.setAttribute('height', String(round(total.h)));
    const clip = `${this.context.prefix}-clip${this.index}`;
    this.surface.draw([
      s(
        'defs',
        {},
        s(
          'clipPath',
          { id: clip },
          s('rect', {
            x: round(this.left),
            y: round(this.top),
            width: round(this.width),
            height: round(this.height),
          }),
        ),
        ...this.patterns(),
      ),
      ...axes,
      s('g', { 'clip-path': `url(#${clip})` }, ...pieces.flatMap(({ shapes }) => shapes)),
      s('g', { class: 'mcf-handles' }, ...pieces.flatMap(({ handles }) => handles)),
      s('g', { class: 'mcf-labels' }, ...texts),
    ]);
    const entries = pieces.flatMap(({ legend }) => legend);
    this.legend.element.toggleAttribute('hidden', !entries.length);
    this.legend.draw(
      entries.map(({ key, swatch, runs, opens }) =>
        h(
          'li',
          { key },
          s(
            'svg',
            {
              class: 'mcf-swatch',
              viewBox: '0 0 28 14',
              width: 28,
              height: 14,
              'aria-hidden': 'true',
            },
            ...swatch,
          ),
          h(
            'span',
            opens ? { class: 'mcf-opens', 'data-for': opens } : {},
            ...runs.map(({ text, script }) =>
              script === 'base' ? h('span', {}, text) : h(script, {}, text),
            ),
          ),
        ),
      ),
    );
  }

  private patterns(): V[] {
    const used = new Set(
      this.compiled.marks
        .filter(({ source }) => source.fill || source.as === 'bars')
        .map(({ source }) => source.series ?? 1),
    );
    return [...used].map((series) => pattern(`${this.context.prefix}-p${this.index}-`, series));
  }

  /** Changes exactly when the drawing of the mark may change. */
  private signature(mark: CompiledMark, k: number): string {
    const { program } = this.context;
    const values = program.parameters;
    let text = this.frame;
    for (const use of mark.uses)
      text += use === TIME ? `|${program.stamp}` : `|${String(values[use])}`;
    if (mark.source.detail) {
      const open = this.context.open(this);
      if (open?.split('.')[0] === `m${k}`) text += open;
    }
    if (mark.source.type === 'image') text += this.context.asset(mark.source.source!);
    return text;
  }

  private build(mark: CompiledMark, k: number): Piece {
    const { program } = this.context;
    const { source } = mark;
    const piece: Piece = {
      shapes: [],
      dots: [],
      labels: [],
      handles: [],
      legend: [],
      boxes: [],
      outline: [],
    };
    let labelled = 0;
    program.copies(mark, (index) => {
      const key = index === null ? `m${k}` : `m${k}.${index}`;
      const value = mark.value?.();
      const named = source.label !== undefined;
      const runs = named
        ? withValue(source.label!, value === undefined ? undefined : this.shown(value), source.unit)
        : [];
      // A repeated name without a value of its own is written once.
      const show = named && (labelled === 0 || (value !== undefined && labelled < 12));
      const before = piece.shapes.length;
      const label = this.shape(mark, key, piece, runs);
      if (piece.shapes.length === before) return;
      if (show) {
        labelled++;
        if (IN_LEGEND.has(source.type)) {
          if (labelled === 1)
            piece.legend.push({
              key,
              swatch: this.swatch(source),
              runs,
              ...(source.detail && { opens: key }),
            });
        } else if (label)
          piece.labels.push({
            key,
            runs,
            strong: source.emphasis === 'strong',
            ...(source.series !== undefined || source.emphasis === 'muted'
              ? {
                  look: ` mcf-tinted mcf-s${source.series ?? 1} mcf-${source.emphasis ?? 'normal'}`,
                }
              : {}),
            at: label,
            ...(source.detail && { opens: key }),
          });
      }
      if (source.detail && (IN_LEGEND.has(source.type) || !show || !label)) {
        const { outline } = piece;
        const last = outline.length / 2 - 1;
        piece.labels.push({
          key: `${key}?`,
          runs: [],
          strong: false,
          opens: key,
          at: (w, h) =>
            [0.25, 0.125, 0.375, 0.5, 0.625, 0.75, 0.875, 0, 0.3, 0.7].map(
              (share): [number, number] => {
                const at = share * last;
                const k = Math.min(Math.floor(at), Math.max(0, last - 1));
                const part = at - k;
                const mix = (offset: number) =>
                  outline[2 * k + offset]! * (1 - part) +
                  (outline[2 * k + 2 + offset] ?? outline[offset]!) * part;
                return [mix(0) - w / 2, mix(1) - h / 2];
              },
            ),
        });
      }
      if (source.detail)
        this.activate(piece, before, key, source, runs.map(({ text }) => text).join(''));
    });
    return piece;
  }
  private shown(value: number): string {
    return Number.isFinite(value) ? formatNumber(value) : this.context.labels.undefined;
  }

  /** Makes the shapes from `from` on one button that opens the explanation. */
  private activate(piece: Piece, from: number, key: string, source: MarkSource, label: string) {
    const name = label || (source.text && labelText(source.text)) || plainStart(source.detail!);
    piece.shapes.push(
      s(
        'g',
        {
          key,
          class: 'mcf-active',
          'data-key': key,
          tabindex: 0,
          role: 'button',
          'aria-expanded': String(this.context.open(this) === key),
          'aria-label': fill(this.context.labels.details, { name }),
        },
        ...piece.shapes.splice(from),
      ),
    );
  }

  /** Draws one copy into `piece` and returns the places for its label. */
  private shape(
    mark: CompiledMark,
    key: string,
    piece: Piece,
    runs: Run[],
  ): ((w: number, h: number) => [number, number][]) | null {
    const { source, fields } = mark;
    const { program } = this.context;
    const { left, top, width, height } = this;
    const area = { width: left + width, height: top + height };
    const series = source.series ?? 1;
    const look = `mcf-s${series} mcf-${source.emphasis ?? 'normal'}`;
    const stroke = `${look} mcf-line mcf-${source.line ?? 'solid'}${source.repeat ? ' mcf-many' : ''}`;
    const numbers = (name: string) => valueOf(fields[name]!) as number[];
    const number = (name: string) => valueOf(fields[name]!) as number;
    const known = (...values: number[]) => values.every((value) => value === value);
    const draw = (lines: Line[], closed = false) => {
      const d = pathOf(lines, closed);
      if (!d) return false;
      piece.outline = lines[0]!;
      piece.shapes.push(s('path', { d, class: stroke }));
      if (source.detail) piece.shapes.push(s('path', { d, class: 'mcf-hit' }));
      piece.dots.push(...along(lines, 7, area));
      return true;
    };
    const closed = (line: Line) => {
      const d = pathOf([line], true);
      piece.outline = [...line, line[0]!, line[1]!];
      if (source.fill)
        piece.shapes.push(
          s('path', { d, class: `${look} mcf-wash` }),
          s('path', {
            d,
            class: `${look} mcf-hatch`,
            fill: `url(#${this.context.prefix}-p${this.index}-${series})`,
          }),
        );
      piece.shapes.push(s('path', { d, class: stroke }));
      if (source.detail)
        piece.shapes.push(
          s('path', { d, class: source.fill ? 'mcf-hit mcf-hit-inside' : 'mcf-hit' }),
        );
      piece.dots.push(...along([[...line, line[0]!, line[1]!]], 7, area));
    };
    /** Inside when it fits, otherwise around the shape. */
    const byBox =
      (x0: number, y0: number, x1: number, y1: number, cx?: number, cy?: number) =>
      (w: number, h: number): [number, number][] => {
        const mx = cx ?? (x0 + x1) / 2;
        const my = cy ?? (y0 + y1) / 2;
        const inside: [number, number][] = [
          [mx - w / 2, my - h / 2],
          [mx - w / 2, my - h * 1.4],
          [mx - w / 2, my + h * 0.4],
        ];
        const outside: [number, number][] = [
          [mx - w / 2, y0 - h - 4],
          [mx - w / 2, y1 + 4],
          [x1 + 6, my - h / 2],
          [x0 - w - 6, my - h / 2],
          [x1 + 4, y0 - h - 2],
          [x0 - w - 4, y1 + 2],
        ];
        return x1 - x0 > w + 8 && y1 - y0 > h + 6 ? [...inside, ...outside] : outside;
      };
    const boxOf = (line: Line, cx?: number, cy?: number) => {
      const xs = line.filter((_, k) => k % 2 === 0);
      const ys = line.filter((_, k) => k % 2);
      return byBox(
        Math.max(left, Math.min(...xs)),
        Math.max(top, Math.min(...ys)),
        Math.min(left + width, Math.max(...xs)),
        Math.min(top + height, Math.max(...ys)),
        cx,
        cy,
      );
    };
    const beside = (p: Pixel, q: Pixel, shares: readonly number[]) => (w: number, h: number) => {
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const nx = -(q[1] - p[1]) / length;
      const ny = (q[0] - p[0]) / length;
      // Far enough from the line for the box to clear it.
      const gap = (Math.abs(nx) * w + Math.abs(ny) * h) / 2 + 5;
      return shares.flatMap((share): [number, number][] => {
        const x = p[0] + (q[0] - p[0]) * share;
        const y = p[1] + (q[1] - p[1]) * share;
        const up = ny > 0 || (ny === 0 && nx > 0) ? -1 : 1;
        return [up, -up].map((side): [number, number] => [
          x + side * nx * gap - w / 2,
          y + side * ny * gap - h / 2,
        ]);
      });
    };
    const clip = (p: Pixel, q: Pixel, margin = 40) =>
      clipSegment(p, q, left - margin, top - margin, left + width + margin, top + height + margin);

    switch (source.type) {
      case 'function':
      case 'area': {
        const domain = fields['domain'] ? numbers('domain') : [this.x.minimum, this.x.maximum];
        if (!known(...domain)) return null;
        // The part that can be seen, evenly spaced on the screen.
        const low = Math.max(Math.min(domain[0]!, domain[1]!), this.x.minimum);
        const high = Math.min(Math.max(domain[0]!, domain[1]!), this.x.maximum);
        if (!(low < high)) return null;
        const from = this.scale(this.x, low);
        const span = this.scale(this.x, high) - from;
        const slot = mark.slots[0]!;
        const { slots } = program.machine;
        const f = fields['expression'] as () => number;
        const samples = Math.max(60, Math.min(400, Math.round((span * width) / 2.5)));
        const evaluate =
          (read: () => number) =>
          (u: number): Pixel => {
            slots[slot] = u === 0 ? low : u === 1 ? high : this.unscale(this.x, from + span * u);
            return [left + (from + span * u) * width, this.py(read())];
          };
        if (source.type === 'function') {
          draw(trace(evaluate(f), samples, area, 14));
          return null;
        }
        const g = (fields['to'] as (() => number) | undefined) ?? (() => 0);
        const floor = (y: number) => (this.y.log && y !== y ? top + height : y);
        const strips: Line[] = [];
        let over: Line = [];
        let under: Line = [];
        const cut = () => {
          if (over.length > 2) {
            const back: Line = [];
            for (let k = under.length - 2; k >= 0; k -= 2) back.push(under[k]!, under[k + 1]!);
            strips.push([...over, ...back]);
          }
          over = [];
          under = [];
        };
        const count = samples * 2;
        const upper = evaluate(f);
        const lower = evaluate(g);
        for (let n = 0; n <= count; n++) {
          const [x, y0] = upper(n / count);
          const y1 = floor(lower(n / count)[1]);
          if (known(y0, y1)) {
            over.push(x, bound(y0));
            under.push(x, bound(y1));
          } else cut();
        }
        cut();
        const d = pathOf(strips, true);
        if (!d) return null;
        piece.shapes.push(s('path', { d, class: `${look} mcf-wash mcf-wash-area` }));
        if (source.detail) piece.shapes.push(s('path', { d, class: 'mcf-hit mcf-hit-inside' }));
        return null;
      }
      case 'parametric': {
        const [a, b] = numbers('domain') as [number, number];
        if (!known(a, b)) return null;
        const slot = mark.slots[0]!;
        const { slots } = program.machine;
        const x = fields['x'] as () => number;
        const y = fields['y'] as () => number;
        draw(
          trace(
            (u) => {
              slots[slot] = u === 1 ? b : a + (b - a) * u;
              return [this.px(x()), this.py(y())];
            },
            240,
            area,
          ),
        );
        return null;
      }
      case 'contour':
        this.contours(mark, key, piece, stroke);
        return null;
      case 'vector_field':
        this.arrows(mark, piece, look);
        return null;
      case 'data': {
        const rows = mark.data!.rows;
        const x = fields['x'] as () => number;
        const y = fields['y'] as () => number;
        const points = rows.map((row): Pixel => {
          program.bind(mark, row);
          return [this.px(x()), this.py(y())];
        });
        const good = points.filter(([px, py]) => known(px, py) && Math.abs(px) < 1e5);
        if (source.as === 'line') {
          const lines: Line[] = [[]];
          for (const p of points)
            if (known(...p)) lines.at(-1)!.push(bound(p[0]), bound(p[1]));
            else lines.push([]);
          draw(lines.filter((line) => line.length > 2));
          return null;
        }
        if (source.as === 'bars') {
          const sorted = good.map(([px]) => px).sort((a, b) => a - b);
          const gaps = sorted
            .slice(1)
            .map((px, n) => px - sorted[n]!)
            .filter((gap) => gap > 0.5);
          const w = Math.min(28, Math.max(2, Math.min(width / 4, ...gaps) * 0.72));
          const base = this.y.log
            ? top + height
            : this.py(Math.max(this.y.minimum, Math.min(this.y.maximum, 0)));
          const bars = good.map(([px, py]): Line => [
            px - w / 2,
            base,
            px - w / 2,
            bound(py),
            px + w / 2,
            bound(py),
            px + w / 2,
            base,
          ]);
          const d = pathOf(bars, true);
          if (d)
            piece.shapes.push(
              s('path', { d, class: `${look} mcf-wash` }),
              s('path', {
                d,
                class: `${look} mcf-hatch`,
                fill: `url(#${this.context.prefix}-p${this.index}-${series})`,
              }),
              s('path', { d, class: stroke }),
            );
        } else {
          const r =
            good.length > 400 ? 2 : good.length > 80 ? 3 : source.emphasis === 'strong' ? 5.5 : 4.5;
          const d = good
            .filter(([px, py]) => px > left - 20 && px < left + width + 20 && Math.abs(py) < 1e4)
            .map(([px, py]) => marker(series, px, py, r))
            .join('');
          if (d) piece.shapes.push(s('path', { d, class: `${look} mcf-dot` }));
        }
        if (source.detail && good.length)
          piece.shapes.push(
            s('path', {
              d: good.map(([px, py]) => circlePath(px, py, 11)).join(''),
              class: 'mcf-hit mcf-hit-inside',
            }),
          );
        for (const p of good) piece.dots.push(...p);
        return null;
      }
      case 'trajectory':
        draw(this.trajectory(mark));
        return null;
      case 'point': {
        const p = this.pixel([number('x'), number('y')]);
        if (!known(...p)) return null;
        piece.outline = [p[0] + 14, p[1] - 14, p[0] - 14, p[1] - 14];
        const inside =
          p[0] >= left - 1 &&
          p[0] <= left + width + 1 &&
          p[1] >= top - 1 &&
          p[1] <= top + height + 1;
        const strong = source.emphasis === 'strong';
        const r = source.repeat ? 3.2 : strong ? 6 : 4.8;
        const dot = s('path', {
          d: marker(source.drag ? 1 : series, bound(p[0]), bound(p[1]), r),
          class: `${look} mcf-dot`,
        });
        if (source.drag) {
          // The handle stays reachable at the edge when the point leaves the view.
          const at: Pixel = [
            Math.max(left, Math.min(left + width, p[0])),
            Math.max(top, Math.min(top + height, p[1])),
          ];
          piece.handles.push(this.handle(source, key, look, at, runs));
          if (!source.detail) piece.shapes.push(s('g', {}));
          else piece.shapes.push(dot);
        } else if (inside) piece.shapes.push(dot);
        else return null;
        if (source.detail)
          piece.shapes.push(
            s('path', { d: circlePath(p[0], p[1], 14), class: 'mcf-hit mcf-hit-inside' }),
          );
        const radius = source.drag ? 10 : r + 1;
        piece.boxes.push({ x: p[0] - radius, y: p[1] - radius, w: 2 * radius, h: 2 * radius });
        return inside || source.drag ? (w, h) => around(p[0], p[1], w, h, radius + 4) : null;
      }
      case 'segment':
      case 'arrow': {
        const p = this.pixel(numbers('from'));
        const q = this.pixel(numbers('to'));
        if (!known(...p, ...q)) return null;
        const visible = clip(p.map(bound) as Pixel, q.map(bound) as Pixel);
        if (!visible) return null;
        const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (source.type === 'segment') {
          draw([[...visible[0], ...visible[1]]]);
          return length > 0.5 ? beside(...visible, [0.5, 0.35, 0.65, 0.2, 0.8]) : null;
        }
        if (length < 1) {
          piece.shapes.push(
            s('path', { d: circlePath(p[0], p[1], 2.5), class: `${look} mcf-dot` }),
          );
          return null;
        }
        const size = Math.min(source.emphasis === 'strong' ? 14 : 11, length * 0.6);
        const ux = (q[0] - p[0]) / length;
        const uy = (q[1] - p[1]) / length;
        const neck: Pixel = [q[0] - ux * size * 0.8, q[1] - uy * size * 0.8];
        const shaft = clip(p, neck);
        if (shaft) draw([[...shaft[0], ...shaft[1]]]);
        piece.shapes.push(s('path', { d: head(q, ux, uy, size), class: `${look} mcf-head` }));
        return (w, h) => {
          const reach = 5 + (Math.abs(ux) * w + Math.abs(uy) * h) / 2;
          return [
            [q[0] + ux * reach - w / 2, q[1] + uy * reach - h / 2],
            ...beside(...visible, [0.85, 0.5, 0.65, 0.3])(w, h),
          ];
        };
      }
      case 'line': {
        const right = left + width;
        const bottom = top + height;
        if (fields['through']) {
          const [x0, y0] = numbers('through') as [number, number];
          const slope = number('slope');
          if (!known(x0, y0, slope)) return null;
          if (this.x.log || this.y.log) {
            const from = this.scale(this.x, this.x.minimum);
            draw(
              trace(
                (u) => {
                  const x = this.unscale(this.x, from + u);
                  return [this.px(x), this.py(y0 + slope * (x - x0))];
                },
                200,
                area,
              ),
            );
            return null;
          }
          const p = this.pixel([x0, y0]);
          const q = this.pixel([
            x0 + (this.x.maximum - this.x.minimum) / Math.hypot(1, slope),
            y0 + (slope * (this.x.maximum - this.x.minimum)) / Math.hypot(1, slope),
          ]);
          const dx = q[0] - p[0];
          const dy = q[1] - p[1];
          const reach =
            (3 * (Math.abs(p[0]) + Math.abs(p[1]) + right + bottom)) / Math.hypot(dx, dy);
          const seen = clipSegment(
            [p[0] - dx * reach, p[1] - dy * reach],
            [p[0] + dx * reach, p[1] + dy * reach],
            left,
            top,
            right,
            bottom,
          );
          if (!seen) return null;
          draw([[...seen[0], ...seen[1]]]);
          return beside(...seen, [0.9, 0.1, 0.8, 0.2, 0.7, 0.3]);
        }
        if (fields['x']) {
          const x = this.px(number('x'));
          if (!known(x) || x < left - 1 || x > right + 1) return null;
          draw([[x, top, x, bottom]]);
          return (w, h) =>
            [0.02, 0.12, 0.22, 0.75, 0.86].flatMap((share): [number, number][] => [
              [x + 6, top + share * height],
              [x - 6 - w, top + share * height],
              ...(share > 0.8
                ? ([[x - w / 2, top + share * height - h]] as [number, number][])
                : []),
            ]);
        }
        const y = this.py(number('y'));
        if (!known(y) || y < top - 1 || y > bottom + 1) return null;
        draw([[left, y, right, y]]);
        return (w, h) =>
          [right - w - 6, left + 6, left + width * 0.7 - w / 2, left + width * 0.3 - w / 2].flatMap(
            (x): [number, number][] => [
              [x, y - h - 3],
              [x, y + 3],
            ],
          );
      }
      case 'polyline':
      case 'polygon': {
        const points = (valueOf(fields['points']!) as number[][]).map(this.pixel);
        if (!known(...points.flat())) return null;
        const line = points.flat().map(bound);
        if (source.type === 'polygon') closed(line);
        else draw([line]);
        const mx = points.reduce((sum, [x]) => sum + x, 0) / points.length;
        const my = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
        return boxOf(line, mx, my);
      }
      case 'rectangle': {
        const [x0, y0] = this.pixel(numbers('from'));
        const [x1, y1] = this.pixel(numbers('to'));
        if (!known(x0, y0, x1, y1)) return null;
        const line = [x0, y0, x1, y0, x1, y1, x0, y1].map(bound);
        closed(line);
        return boxOf(line);
      }
      case 'circle':
      case 'ellipse':
      case 'arc': {
        const [cx, cy] = numbers('center') as [number, number];
        const rx = number(source.type === 'ellipse' ? 'rx' : 'radius');
        const ry = source.type === 'ellipse' ? number('ry') : rx;
        const turn = source.type === 'ellipse' && fields['rotation'] ? number('rotation') : 0;
        const from = source.type === 'arc' ? number('start') : 0;
        const to = source.type === 'arc' ? number('end') : TAU;
        if (!known(cx, cy, rx, ry, turn, from, to) || rx < 0 || ry < 0) return null;
        const at = (angle: number): Pixel => {
          const x = rx * Math.cos(angle);
          const y = ry * Math.sin(angle);
          return this.pixel([
            cx + x * Math.cos(turn) - y * Math.sin(turn),
            cy + x * Math.sin(turn) + y * Math.cos(turn),
          ]);
        };
        const count = Math.min(720, Math.max(8, Math.ceil(Math.abs(to - from) / (TAU / 90))));
        const line: Line = [];
        for (let n = 0; n <= count - (source.type === 'arc' ? 0 : 1); n++) {
          const p = at(from + ((to - from) * n) / count);
          if (known(...p)) line.push(bound(p[0]), bound(p[1]));
        }
        if (source.type === 'arc') {
          draw([line]);
          const [mx, my] = at((from + to) / 2);
          const [ox, oy] = this.pixel([cx, cy]);
          const d = Math.hypot(mx - ox, my - oy) || 1;
          return (w, h) => [
            [
              mx + ((mx - ox) / d) * (w / 2 + 6) - w / 2,
              my + ((my - oy) / d) * (h / 2 + 6) - h / 2,
            ],
            [
              mx - ((mx - ox) / d) * (w / 2 + 6) - w / 2,
              my - ((my - oy) / d) * (h / 2 + 6) - h / 2,
            ],
          ];
        }
        closed(line);
        return boxOf(line, ...this.pixel([cx, cy]));
      }
      case 'angle': {
        const vertex = numbers('vertex');
        const a = numbers('from');
        const b = numbers('to');
        const [v, p, q] = [vertex, a, b].map(this.pixel) as [Pixel, Pixel, Pixel];
        if (!known(...v, ...p, ...q)) return null;
        const one = Math.atan2(v[1] - p[1], p[0] - v[0]);
        const two = Math.atan2(v[1] - q[1], q[0] - v[0]);
        let sweep = two - one;
        while (sweep < 0) sweep += TAU;
        const reach = Math.min(
          24,
          0.7 *
            Math.max(
              10,
              Math.min(Math.hypot(p[0] - v[0], p[1] - v[1]), Math.hypot(q[0] - v[0], q[1] - v[1])),
            ),
        );
        const along = (angle: number, r: number): Pixel => [
          v[0] + r * Math.cos(angle),
          v[1] - r * Math.sin(angle),
        ];
        const ax = a[0]! - vertex[0]!;
        const ay = a[1]! - vertex[1]!;
        const bx = b[0]! - vertex[0]!;
        const by = b[1]! - vertex[1]!;
        const degrees = (Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180) / Math.PI;
        const line: Line = [];
        if (Math.abs(degrees - 90) < 0.25) {
          const r = reach * 0.6;
          const corner: Pixel = [
            along(one, r)[0] + along(two, r)[0] - v[0],
            along(one, r)[1] + along(two, r)[1] - v[1],
          ];
          line.push(...along(one, r), ...corner, ...along(two, r));
        } else for (let n = 0; n <= 32; n++) line.push(...along(one + (sweep * n) / 32, reach));
        draw([line]);
        const middle = one + sweep / 2;
        return (w, h) =>
          [reach + 6, reach + 16].map((r): [number, number] => {
            const extra = (Math.abs(Math.cos(middle)) * w + Math.abs(Math.sin(middle)) * h) / 2;
            const [x, y] = along(middle, r + extra);
            return [x - w / 2, y - h / 2];
          });
      }
      case 'text': {
        const [x, y] = this.pixel(numbers('at'));
        if (!known(x, y)) return null;
        const { measure, labels } = this.context;
        const value = mark.value?.();
        const text = withValue(
          source.text!,
          value === undefined
            ? undefined
            : Number.isFinite(value)
              ? formatNumber(value)
              : labels.undefined,
          source.unit,
        );
        const strong = source.emphasis === 'strong';
        const w = measure.runs(text, strong);
        const tall = measure.size * 1.25;
        const align = source.align ?? 'middle';
        const x0 = Math.max(
          left + 2,
          Math.min(
            left + width - w - 2,
            align === 'middle' ? x - w / 2 : align === 'end' ? x - w : x,
          ),
        );
        const y0 = Math.max(top + 1, Math.min(top + height - tall - 1, y - tall / 2));
        if (x < left - 1 || x > left + width + 1 || y < top - 1 || y > top + height + 1)
          return null;
        piece.boxes.push({ x: x0, y: y0, w, h: tall });
        piece.outline = [x0 + w + 12, y0 + tall / 2, x0 - 12, y0 + tall / 2];
        piece.shapes.push(
          s(
            'text',
            {
              x: round(x0),
              y: round(y0 + tall * 0.78),
              class: `mcf-label mcf-${source.emphasis ?? 'normal'}${strong ? ' mcf-label-strong' : ''}`,
            },
            ...spans(text, measure.size),
          ),
        );
        if (source.detail)
          piece.shapes.push(
            s('rect', {
              x: round(x0 - 6),
              y: round(y0 - 4),
              width: round(w + 12),
              height: round(tall + 8),
              class: 'mcf-hit mcf-hit-inside',
            }),
          );
        return null;
      }
      case 'image': {
        const [x0, y0] = this.pixel(numbers('from'));
        const [x1, y1] = this.pixel(numbers('to'));
        const href = this.context.asset(source.source!);
        if (!known(x0, y0, x1, y1)) return null;
        const box = {
          x: round(Math.min(x0, x1)),
          y: round(Math.min(y0, y1)),
          width: round(Math.abs(x1 - x0)),
          height: round(Math.abs(y1 - y0)),
        };
        piece.shapes.push(
          href
            ? s('image', { ...box, href, preserveAspectRatio: 'none' })
            : s('rect', { ...box, class: 'mcf-missing' }),
        );
        if (source.detail)
          piece.shapes.push(s('rect', { ...box, class: 'mcf-hit mcf-hit-inside' }));
        return byBox(box.x, box.y, box.x + box.width, box.y + box.height);
      }
      default:
        return null;
    }
  }

  private handle(source: MarkSource, key: string, look: string, [x, y]: Pixel, runs: Run[]): V {
    const { program, labels } = this.context;
    const names = source.drag!.map((axis) => String(source[axis]));
    const values = names.map((name) => Number(program.parameters[name]));
    const parameter = program.figure.parameters!.find(({ id }) => id === names[0])!;
    const name =
      labelText(source.label ?? '') ||
      names.map((n) => plainStart(program.describe(n).label)).join(', ');
    return s(
      'g',
      {
        key,
        class: `mcf-handle ${look}`,
        'data-drag': key,
        tabindex: 0,
        role: 'slider',
        'aria-label': name || runs.map(({ text }) => text).join(''),
        'aria-roledescription': labels.dragHelp,
        'aria-valuemin': parameter.minimum,
        'aria-valuemax': parameter.maximum,
        'aria-valuenow': values[0],
        'aria-valuetext': names
          .map((n, k) => `${plainStart(program.describe(n).label)} ${formatNumber(values[k]!)}`)
          .join(', '),
      },
      s('circle', { class: 'mcf-grab', cx: round(x), cy: round(y), r: 22 }),
      s('circle', { class: 'mcf-halo', cx: round(x), cy: round(y), r: 11 }),
      s('circle', { class: 'mcf-dot', cx: round(x), cy: round(y), r: 6 }),
    );
  }

  private contours(mark: CompiledMark, key: string, piece: Piece, stroke: string) {
    const { program } = this.context;
    const { slots } = program.machine;
    const [sx, sy] = mark.slots as [number, number];
    const f = mark.fields['expression'] as () => number;
    const { left, top, width, height } = this;
    const columns = Math.max(61, Math.min(110, Math.round(width / 6)));
    const rows = Math.max(41, Math.min(90, Math.round(height / 6)));
    // The samples and the search for every level; the expression counts for itself.
    program.machine.charge(columns * rows * (1 + mark.source.levels!.length));
    const values = new Float64Array(columns * rows);
    for (let row = 0; row < rows; row++) {
      const y = this.unscale(this.y, 1 - row / (rows - 1));
      for (let column = 0; column < columns; column++) {
        slots[sx] = this.unscale(this.x, column / (columns - 1));
        slots[sy] = y;
        values[row * columns + column] = f();
      }
    }
    const place = (column: number, row: number): Pixel => [
      left + (column / (columns - 1)) * width,
      top + (row / (rows - 1)) * height,
    ];
    const area = { width: left + width, height: top + height };
    for (const level of mark.source.levels!) {
      const lines = contour(values, columns, rows, level, place);
      if (!lines.length) continue;
      piece.shapes.push(s('path', { d: pathOf(lines), class: `${stroke} mcf-contour` }));
      const longest = lines.reduce((best, line) => (line.length > best.length ? line : best));
      const runs: Run[] = [{ text: formatNumber(level), script: 'base' }];
      const spots = [0.5, 0.25, 0.75, 0.38, 0.62, 0.12, 0.88].map(
        (share) => 2 * Math.floor((longest.length / 2 - 1) * share),
      );
      if (longest.length > 16)
        piece.labels.push({
          key: `${key}/${level}`,
          runs,
          strong: false,
          small: true,
          optional: true,
          at: (w, h) =>
            spots.map((k): [number, number] => [longest[k]! - w / 2, longest[k + 1]! - h / 2]),
        });
      piece.dots.push(...along(lines, 14, area));
    }
  }

  private arrows(mark: CompiledMark, piece: Piece, look: string) {
    const { program } = this.context;
    const { slots } = program.machine;
    const { source, fields } = mark;
    const [sx, sy] = mark.slots as [number, number];
    const fx = fields['x'] as () => number;
    const fy = fields['y'] as () => number;
    const columns = source.columns ?? 15;
    const rows = source.rows ?? 11;
    program.machine.charge(columns * rows);
    const cellX = this.width / columns;
    const cellY = this.height / rows;
    const perX = this.width / (this.x.maximum - this.x.minimum);
    const perY = this.height / (this.y.maximum - this.y.minimum);
    const found: { x: number; y: number; dx: number; dy: number }[] = [];
    // An arrow fits its cell when it stays inside in both directions.
    let excess = 0;
    for (let row = 0; row < rows; row++)
      for (let column = 0; column < columns; column++) {
        const x = this.unscale(this.x, (column + 0.5) / columns);
        const y = this.unscale(this.y, (row + 0.5) / rows);
        slots[sx] = x;
        slots[sy] = y;
        const dx = fx() * perX;
        const dy = -fy() * perY;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue;
        found.push({ x: this.px(x), y: this.py(y), dx, dy });
        excess = Math.max(excess, Math.abs(dx) / cellX, Math.abs(dy) / cellY);
      }
    const reach = Math.min(cellX, cellY) * 0.8;
    let shafts = '';
    let heads = '';
    let still = '';
    for (const { x, y, dx, dy } of found) {
      const size = Math.hypot(dx, dy);
      const length =
        source.length === 'uniform' ? (size > 0 ? reach : 0) : excess ? (size * 0.92) / excess : 0;
      if (length < 1.2) {
        still += circlePath(x, y, 1.1);
        continue;
      }
      const ux = dx / size;
      const uy = dy / size;
      const tip: Pixel = [x + (ux * length) / 2, y + (uy * length) / 2];
      const cap = Math.min(6.5, length * 0.45);
      shafts += pathOf([
        [
          x - (ux * length) / 2,
          y - (uy * length) / 2,
          tip[0] - ux * cap * 0.7,
          tip[1] - uy * cap * 0.7,
        ],
      ]);
      heads += head(tip, ux, uy, cap);
    }
    if (!found.length) return;
    piece.shapes.push(
      s(
        'g',
        { class: `${look} mcf-field` },
        s('path', { d: shafts, class: 'mcf-line' }),
        s('path', { d: heads + still, class: 'mcf-head' }),
      ),
    );
  }

  /** The path up to the cursor. The pixels of the whole run are kept for playing. */
  private trajectory(mark: CompiledMark): Line[] {
    const { program } = this.context;
    const { run } = program;
    if (!run || !run.points) return [];
    const k = this.compiled.marks.indexOf(mark);
    let known = this.runs.get(k);
    if (!known || known.run !== run || known.frame !== this.frame) {
      const x = mark.fields['x'] as () => number;
      const y = mark.fields['y'] as () => number;
      const values = new Float64Array(run.points * 2);
      for (let n = 0; n < run.points; n++) {
        program.seek(n);
        values[2 * n] = this.px(x());
        values[2 * n + 1] = this.py(y());
      }
      program.seek(program.cursor);
      known = { run, frame: this.frame, values };
      this.runs.set(k, known);
    }
    const { values } = known;
    const lines: Line[] = [];
    let line: Line = [];
    const last = program.cursor;
    for (let n = 0; n <= last; n++) {
      const px = values[2 * n]!;
      const py = values[2 * n + 1]!;
      if (px !== px || py !== py) {
        if (line.length > 2) lines.push(line);
        line = [];
        continue;
      }
      // Points that the eye cannot tell apart are left out.
      const at = line.length;
      if (at > 2 && n < last && Math.abs(line[at - 2]! - px) + Math.abs(line[at - 1]! - py) < 0.8)
        continue;
      line.push(bound(px), bound(py));
    }
    if (line.length > 2) lines.push(line);
    return lines;
  }

  private swatch(source: MarkSource): V[] {
    const series = source.series ?? 1;
    const look = `mcf-s${series} mcf-${source.emphasis ?? 'normal'}`;
    if (source.type === 'data' && source.as !== 'line')
      return source.as === 'bars'
        ? [
            s('rect', { x: 9, y: 1, width: 10, height: 12, class: `${look} mcf-wash` }),
            s('rect', { x: 9, y: 1, width: 10, height: 12, class: `${look} mcf-line` }),
          ]
        : [s('path', { d: marker(series, 14, 7, 4.5), class: `${look} mcf-dot` })];
    if (source.type === 'area')
      return [
        s('rect', { x: 3, y: 1, width: 22, height: 12, class: `${look} mcf-wash mcf-wash-area` }),
      ];
    if (source.type === 'vector_field')
      return [
        s('path', { d: 'M4 7L18 7', class: `${look} mcf-line` }),
        s('path', { d: head([24, 7], 1, 0, 8), class: `${look} mcf-head` }),
      ];
    return [s('path', { d: 'M2 7L26 7', class: `${look} mcf-line mcf-${source.line ?? 'solid'}` })];
  }

  // ---- acting

  private listen() {
    const { context, svg } = this;
    const drag = (event: Event) =>
      (event.target as Element).closest?.('[data-drag]')?.getAttribute('data-drag') ?? null;
    let active: { mark: MarkSource; pointer: number } | null = null;
    const markOf = (key: string) => this.compiled.marks[Number(/^m(\d+)/.exec(key)![1])]!.source;
    svg.addEventListener('pointerdown', (event) => {
      const key = drag(event);
      if (key === null || event.button) return;
      active = { mark: markOf(key), pointer: event.pointerId };
      svg.setPointerCapture(event.pointerId);
      svg.classList.add('mcf-dragging');
      event.preventDefault();
      (svg.querySelector(`[data-drag="${key}"]`) as SVGElement | null)?.focus({
        preventScroll: true,
      });
    });
    // `touch-action` of a part of a drawing is not honoured everywhere.
    svg.addEventListener(
      'touchstart',
      (event) => {
        if (drag(event) !== null) event.preventDefault();
      },
      { passive: false },
    );
    svg.addEventListener('pointermove', (event) => {
      if (!active || event.pointerId !== active.pointer) return;
      const box = svg.getBoundingClientRect();
      const factor = svg.viewBox.baseVal.width / box.width || 1;
      const u = ((event.clientX - box.left) * factor - this.left) / this.width;
      const v = 1 - ((event.clientY - box.top) * factor - this.top) / this.height;
      const target = { x: this.unscale(this.x, u), y: this.unscale(this.y, v) };
      const values: Record<string, number> = {};
      for (const axis of active.mark.drag!) {
        const parameter = this.parameter(active.mark, axis);
        values[parameter.id] = nearestSettable(parameter, target[axis]);
      }
      context.change(values);
    });
    const end = (event: PointerEvent) => {
      if (event.pointerId !== active?.pointer) return;
      active = null;
      svg.classList.remove('mcf-dragging');
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('keydown', (event) => {
      const key = drag(event);
      if (key === null) return;
      const move = {
        ArrowRight: ['x', 1],
        ArrowLeft: ['x', -1],
        ArrowUp: ['y', 1],
        ArrowDown: ['y', -1],
      }[event.key] as ['x' | 'y', 1 | -1] | undefined;
      if (!move) return;
      event.preventDefault();
      const mark = markOf(key);
      // With one axis, both pairs of keys move the point, as on every slider.
      const axis = mark.drag!.includes(move[0]) ? move[0] : mark.drag![0]!;
      const parameter = this.parameter(mark, axis);
      const value = Number(context.program.parameters[parameter.id]);
      context.change({ [parameter.id]: stepValue(parameter, value, move[1]) });
    });
    const open = (event: Event) => {
      const target = event.target as Element;
      const key =
        target.closest('[data-key]')?.getAttribute('data-key') ??
        target.closest('[data-for]')?.getAttribute('data-for');
      if (!key) return false;
      const mark = markOf(key);
      const name = mark.label ?? mark.text;
      context.toggle(this, key, name ? labelText(name) : plainStart(mark.detail!), mark.detail!);
      return true;
    };
    this.element.addEventListener('click', open);
    this.element.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && open(event)) event.preventDefault();
    });
  }
  private parameter(mark: MarkSource, axis: 'x' | 'y'): ParameterSource {
    return this.context.program.figure.parameters!.find(({ id }) => id === mark[axis])!;
  }

  // ---- data alternative

  data(): DataTable[] {
    const { program, labels } = this.context;
    const { slots } = program.machine;
    const show = (value: number) =>
      Number.isFinite(value) ? formatNumber(value) : labels.undefined;
    const head = (axis: Axis, name: string) => ({
      text: axis.label ? labelText(axis.label) : name,
      ...(axis.unit && { unit: axis.unit }),
    });
    const headX = head(this.x, 'x');
    const headY = head(this.y, 'y');
    const tables: DataTable[] = [];
    let curves = 0;
    const nameOf = (source: MarkSource, index: number | null) => {
      const name = source.label
        ? labelText(source.label)
        : fill(labels.curve, { number: ++curves });
      return index === null ? name : `${name}, ${source.repeat!.index} = ${index}`;
    };
    // Functions share one column of x values.
    const shared: { name: string; values: string[] }[] = [];
    const places = Array.from({ length: 21 }, (_, n) => this.unscale(this.x, n / 20));
    const points: string[][] = [];
    for (const mark of this.compiled.marks) {
      const { source, fields } = mark;
      const x = fields['x'] as (() => number) | undefined;
      const y = fields['y'] as (() => number) | undefined;
      let copies = 0;
      program.copies(mark, (index) => {
        if (++copies > 40) return;
        if (source.type === 'function' || source.type === 'area') {
          if (shared.length >= 8) return;
          const domain = fields['domain'] ? (valueOf(fields['domain']) as number[]) : null;
          const add = (read: () => number, suffix = '') =>
            shared.push({
              name: nameOf(source, index) + suffix,
              values: places.map((place) => {
                if (domain && !(place >= domain[0]! && place <= domain[1]!)) return '';
                slots[mark.slots[0]!] = place;
                return show(read());
              }),
            });
          add(fields['expression'] as () => number);
        } else if (source.type === 'parametric') {
          const [a, b] = valueOf(fields['domain']!) as [number, number];
          tables.push({
            caption: nameOf(source, index),
            head: [{ text: source.variable! }, headX, headY],
            rows: Array.from({ length: 21 }, (_, n) => {
              const u = a + ((b - a) * n) / 20;
              slots[mark.slots[0]!] = u;
              return [show(u), show(x!()), show(y!())];
            }),
          });
        } else if (source.type === 'data')
          tables.push({
            caption: source.label ? labelText(source.label) : source.dataset!,
            head: [headX, headY],
            rows: mark.data!.rows.map((row) => {
              program.bind(mark, row);
              return [show(x!()), show(y!())];
            }),
          });
        else if (source.type === 'trajectory' && program.run?.points) {
          const { run } = program;
          const rows = stops(program.cursor + 1).map((n) => {
            program.seek(n);
            return [formatNumber(n * run.step), show(x!()), show(y!())];
          });
          program.seek(program.cursor);
          const { label, unit } = program.describe('t');
          tables.push({
            caption: nameOf(source, index),
            head: [{ text: label, rich: true, ...(unit && { unit }) }, headX, headY],
            rows,
          });
        } else if (source.type === 'point')
          points.push([
            source.label
              ? labelText(source.label)
              : index === null
                ? ''
                : `${source.repeat!.index} = ${index}`,
            show(x!()),
            show(y!()),
          ]);
        else if (source.type === 'line' && (x || y))
          points.push([
            source.label ? labelText(source.label) : '',
            x ? show(x()) : '',
            y ? show(y()) : '',
          ]);
      });
    }
    if (shared.length)
      tables.unshift({
        caption: shared.map(({ name }) => name).join(', '),
        head: [headX, ...shared.map(({ name }) => ({ text: name }))],
        rows: places.map((place, n) => [show(place), ...shared.map(({ values }) => values[n]!)]),
      });
    if (points.length)
      tables.push({
        caption: labels.points,
        head: [{ text: labels.label }, headX, headY],
        rows: points,
      });
    return tables;
  }
}

const EMPTY: Piece = {
  shapes: [],
  dots: [],
  labels: [],
  handles: [],
  legend: [],
  boxes: [],
  outline: [],
};

/** About 21 grid points of `count`, with the first and the last. */
export function stops(count: number): number[] {
  if (count <= 25) return Array.from({ length: Math.max(0, count) }, (_, n) => n);
  return Array.from({ length: 21 }, (_, n) => Math.round((n * (count - 1)) / 20));
}

/** The small “i” that marks a part with an explanation. */
export const signOf = (x: number, y: number, size: number, key: string): V =>
  s(
    'g',
    { class: 'mcf-sign', 'data-for': key, 'aria-hidden': 'true' },
    s('circle', { cx: round(x), cy: round(y), r: round(size * 0.56) }),
    s('text', { x: round(x), y: round(y + size * 0.3), 'text-anchor': 'middle' }, 'i'),
  );

const circlePath = (x: number, y: number, r: number) =>
  `M${round(x - r)} ${round(y)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

/** The outline of a marker; every series has its own shape. */
export function marker(series: number, x: number, y: number, r: number): string {
  if (series === 1) return circlePath(x, y, r);
  const polygon = (points: [number, number][]) =>
    points
      .map(([dx, dy], k) => `${k ? 'L' : 'M'}${round(x + dx * r)} ${round(y + dy * r)}`)
      .join('') + 'Z';
  switch (series) {
    case 2:
      return polygon([
        [-0.95, -0.95],
        [0.95, -0.95],
        [0.95, 0.95],
        [-0.95, 0.95],
      ]);
    case 3:
      return polygon([
        [0, -1.25],
        [1.15, 0.8],
        [-1.15, 0.8],
      ]);
    case 4:
      return polygon([
        [0, -1.35],
        [1.35, 0],
        [0, 1.35],
        [-1.35, 0],
      ]);
    case 5:
      return polygon([
        [0, 1.25],
        [1.15, -0.8],
        [-1.15, -0.8],
      ]);
    default:
      return polygon([
        [-0.4, -1.2],
        [0.4, -1.2],
        [0.4, -0.4],
        [1.2, -0.4],
        [1.2, 0.4],
        [0.4, 0.4],
        [0.4, 1.2],
        [-0.4, 1.2],
        [-0.4, 0.4],
        [-1.2, 0.4],
        [-1.2, -0.4],
        [-0.4, -0.4],
      ]);
  }
}
/** An arrow head with its tip at a point. */
export function head([x, y]: Pixel, ux: number, uy: number, size: number): string {
  const w = size * 0.42;
  const bx = x - ux * size;
  const by = y - uy * size;
  return `M${round(x)} ${round(y)}L${round(bx - uy * w)} ${round(by + ux * w)}L${round(bx + uy * w)} ${round(by - ux * w)}Z`;
}
/** A hatch for the filled shapes of a series, so that they differ without colour. */
export function pattern(prefix: string, series: number): V {
  const lines = ['', 'M0 8L8 0', 'M4 4h.01', 'M0 0L8 8', 'M0 4H8M4 0V8', 'M0 4H8'][series - 1]!;
  return s(
    'pattern',
    { id: `${prefix}${series}`, width: 8, height: 8, patternUnits: 'userSpaceOnUse' },
    lines
      ? s('path', {
          d: lines,
          class: `mcf-s${series} mcf-hatching${series === 3 ? ' mcf-hatching-dots' : ''}`,
        })
      : s('path', { d: '' }),
  );
}
