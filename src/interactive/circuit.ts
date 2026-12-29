/** The `circuit` view (Section 29.5): standard symbols on an integer grid. */
import { formatNumber } from './format.js';
import { labelText, type Run } from './label.js';
import { fill } from './labels.js';
import type { CompiledView } from './model.js';
import { Placer, round, spans, withValue } from './place.js';
import { head, signOf } from './plane.js';
import type { CircuitSource, ComponentSource } from './types.js';
import { el, s, Surface, type V } from './vdom.js';
import { plainStart, type View, type ViewContext } from './view.js';

type P = readonly [number, number];
/** Symbols are drawn along the x axis, centred at 0, from `-half` to `half`. */
interface Symbol_ {
  half: number;
  /** Half of the height, for labels. */
  rise: number;
  path: string;
  /** Parts that are filled with the line colour. */
  solid?: string;
  /** Parts that hide the wire behind them. */
  body?: string;
  letter?: string;
}
const round_ = 'M-15 0a15 15 0 1 0 30 0a15 15 0 1 0 -30 0Z';
const SYMBOLS: Record<string, Symbol_> = {
  resistor: {
    half: 21,
    rise: 8,
    path: 'M-21 0L-17.5 -8L-10.5 8L-3.5 -8L3.5 8L10.5 -8L17.5 8L21 0',
  },
  capacitor: { half: 4, rise: 13, path: 'M-4 -13V13M4 -13V13' },
  inductor: {
    half: 22,
    rise: 9,
    path: 'M-22 0a5.5 6.5 0 0 1 11 0a5.5 6.5 0 0 1 11 0a5.5 6.5 0 0 1 11 0a5.5 6.5 0 0 1 11 0',
  },
  // The long plate is the positive terminal and stands at the `to` end.
  battery: { half: 4, rise: 15, path: 'M-4 -7V7M4 -15V15' },
  source: { half: 15, rise: 15, path: `${round_}M-10 0H-4M4 0H10M7 -3V3`, body: round_ },
  current_source: {
    half: 15,
    rise: 15,
    path: `${round_}M-9 0H4`,
    body: round_,
    solid: head([10, 0], 1, 0, 8),
  },
  lamp: {
    half: 15,
    rise: 15,
    path: `${round_}M-10.6 -10.6L10.6 10.6M-10.6 10.6L10.6 -10.6`,
    body: round_,
  },
  ammeter: { half: 15, rise: 15, path: round_, body: round_, letter: 'A' },
  voltmeter: { half: 15, rise: 15, path: round_, body: round_, letter: 'V' },
  diode: { half: 9, rise: 10, path: 'M9 -10V10', solid: 'M-9 -10L9 0L-9 10Z' },
};

export class CircuitView implements View {
  readonly element: HTMLElement;
  private readonly svg: SVGSVGElement;
  private readonly surface: Surface;
  private readonly source: CircuitSource;
  private readonly placer = new Placer();

  constructor(
    private readonly context: ViewContext,
    readonly compiled: CompiledView,
  ) {
    this.source = compiled.source as CircuitSource;
    this.element = el(context.document, 'div', { class: 'mcf-drawing' });
    this.svg = context.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'mcf-svg mcf-circuit');
    this.surface = new Surface(this.svg);
    this.element.append(this.svg);
    const open = (event: Event) => {
      const target = event.target as Element;
      const key =
        target.closest('[data-key]')?.getAttribute('data-key') ??
        target.closest('[data-for]')?.getAttribute('data-for');
      if (!key) return false;
      const part = this.source.components[Number(key.slice(1))]!;
      context.toggle(this, key, part.label ? labelText(part.label) : this.kind(part), part.detail!);
      return true;
    };
    this.svg.addEventListener('click', open);
    this.svg.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && open(event)) event.preventDefault();
    });
  }
  private kind({ type }: ComponentSource): string {
    return this.context.labels[type as 'wire'] ?? type;
  }
  private runs(k: number): Run[] {
    const { label, unit } = this.source.components[k]!;
    const value = this.compiled.components[k]!.value?.();
    if (label === undefined) return [];
    return withValue(
      label,
      value === undefined
        ? undefined
        : Number.isFinite(value)
          ? formatNumber(value)
          : this.context.labels.undefined,
      unit,
    );
  }

  draw(available: number): void {
    const { measure } = this.context;
    const size = measure.size;
    const { components } = this.source;
    const ends = components.flatMap(({ from, to, at }) => (at ? [at] : [from!, to!]));
    const left = Math.min(...ends.map(([x]) => x));
    const right = Math.max(...ends.map(([x]) => x));
    const top = Math.min(...ends.map(([, y]) => y));
    const bottom = Math.max(...ends.map(([, y]) => y));
    const texts = components.map((_, k) => this.runs(k));
    // Labels of upright components at the sides need room outside the grid.
    const side = (column: number) =>
      Math.max(
        20,
        ...components.map(({ from, to, at, detail }, k) => {
          const upright = at ? at[0] === column : from![0] === column && to![0] === column;
          return upright && texts[k]!.length
            ? measure.runs(texts[k]!) + 26 + (detail ? size * 1.5 : 0)
            : 0;
        }),
      );
    // The shortest component must hold its symbol.
    const shortest = Math.min(
      99,
      ...components
        .filter(({ type, from }) => from && type !== 'wire')
        .map(({ from, to }) => Math.abs(from![0] - to![0]) + Math.abs(from![1] - to![1])),
    );
    // What is left beside the smallest readable drawing goes to the labels at the sides.
    const room = available - (right - left) * Math.max(24, 40 / shortest);
    let padLeft = side(left);
    let padRight = right > left ? side(right) : 20;
    if (padLeft + padRight > room) {
      if (padLeft > padRight) padLeft = Math.max(20, room - padRight);
      else padRight = Math.max(20, room - padLeft);
    }
    const wanted = Math.min(64, Math.max(30, 74 / shortest));
    const unit = Math.min(wanted, (available - padLeft - padRight) / Math.max(1, right - left));
    const scale = Math.min(1, (unit * shortest) / 52);
    const padTop = size * 1.25 + 26;
    const padBottom = size * 2.2 + 12;
    const width = padLeft + padRight + (right - left) * unit;
    const height = padTop + padBottom + (bottom - top) * unit;
    const place = ([x, y]: P): [number, number] => [
      padLeft + (x - left) * unit,
      padTop + (y - top) * unit,
    ];
    const { placer } = this;
    placer.begin({ x: 1, y: 1, w: width - 2, h: height - 2 });
    const shapes: V[] = [];
    const labels: V[] = [];
    // A dot where three or more ends meet.
    const meets = new Map<string, number>();
    for (const { from, to } of components)
      for (const p of from ? [from, to!] : []) meets.set(p.join(), (meets.get(p.join()) ?? 0) + 1);
    const requests: (() => void)[] = [];
    components.forEach((part, k) => {
      const look = `mcf-circuit-part mcf-s${part.series ?? 1} mcf-${part.emphasis ?? 'normal'}${part.series ? ' mcf-colored' : ''}`;
      const content: V[] = [];
      let centre: [number, number];
      let rise = 8;
      let upright = false;
      if (part.at) {
        const [x, y] = place(part.at);
        centre = [x, y];
        if (part.type === 'ground') {
          content.push(
            s('path', {
              d: `M${round(x)} ${round(y)}v10m-11 0h22m-18 5h14m-10 5h6`,
              class: 'mcf-line',
            }),
          );
          placer.take({ x: x - 12, y, w: 24, h: 24 });
        } else {
          content.push(s('circle', { cx: round(x), cy: round(y), r: 4, class: 'mcf-filled' }));
          placer.take({ x: x - 5, y: y - 5, w: 10, h: 10 });
        }
        rise = 10;
      } else {
        const p = place(part.from!);
        const q = place(part.to!);
        const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
        upright = Math.abs(q[0] - p[0]) < 1;
        centre = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        const turn = Math.round((Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI);
        const half = length / 2;
        const symbol = SYMBOLS[part.type];
        const move = `translate(${round(centre[0])} ${round(centre[1])}) rotate(${turn})`;
        if (part.type === 'switch') {
          const on = this.compiled.components[k]!.closed!() === 1;
          const r = 16 * scale;
          content.push(
            s(
              'g',
              { transform: move },
              s('path', {
                d: `M${round(-half)} 0H${round(-r)}M${round(r)} 0H${round(half)}M${round(-r)} 0L${on ? `${round(r)} 0` : `${round(r * 0.75)} ${round(-r * 0.95)}`}`,
                class: 'mcf-line',
              }),
              s('circle', { cx: round(-r), cy: 0, r: 3, class: 'mcf-filled' }),
              s('circle', { cx: round(r), cy: 0, r: 3, class: 'mcf-filled' }),
            ),
          );
          rise = 17 * scale;
        } else if (symbol) {
          const { half: h, path, solid, body, letter } = symbol;
          rise = symbol.rise * scale;
          content.push(
            s(
              'g',
              { transform: move },
              s('path', {
                d: `M${round(-half)} 0H${round(-h * scale)}M${round(h * scale)} 0H${round(half)}`,
                class: 'mcf-line',
              }),
              s(
                'g',
                { transform: scale < 1 ? `scale(${round(scale * 10) / 10})` : undefined },
                body ? s('path', { d: body, class: 'mcf-body' }) : null,
                s('path', { d: path, class: 'mcf-line' }),
                solid ? s('path', { d: solid, class: 'mcf-filled' }) : null,
                letter
                  ? s(
                      'text',
                      {
                        class: 'mcf-letter',
                        'text-anchor': 'middle',
                        y: 5,
                        transform: `rotate(${-turn})`,
                      },
                      letter,
                    )
                  : null,
              ),
            ),
          );
          const [hx, hy] = upright ? [rise, h * scale] : [h * scale, rise];
          placer.take({ x: centre[0] - hx, y: centre[1] - hy, w: 2 * hx, h: 2 * hy });
        } else
          content.push(
            s('path', {
              d: `M${round(p[0])} ${round(p[1])}L${round(q[0])} ${round(q[1])}`,
              class: 'mcf-line',
            }),
          );
        const points: number[] = [];
        for (let at = 0; at <= length; at += 9)
          points.push(p[0] + ((q[0] - p[0]) * at) / length, p[1] + ((q[1] - p[1]) * at) / length);
        placer.avoid(points);
        if (part.detail)
          content.push(
            s('rect', {
              x: round(centre[0] - 22),
              y: round(centre[1] - 22),
              width: 44,
              height: 44,
              class: 'mcf-hit mcf-hit-inside',
            }),
          );
      }
      const key = `c${k}`;
      const runs = texts[k]!;
      shapes.push(
        part.detail
          ? s(
              'g',
              {
                key,
                class: `mcf-active ${look}`,
                'data-key': key,
                tabindex: 0,
                role: 'button',
                'aria-expanded': String(this.context.open(this) === key),
                'aria-label': fill(this.context.labels.details, {
                  name: runs.length
                    ? `${this.kind(part)} ${runs.map(({ text }) => text).join('')}`
                    : this.kind(part) || plainStart(part.detail),
                }),
              },
              ...content,
            )
          : s('g', { key, class: look }, ...content),
      );
      if (!runs.length && !part.detail) return;
      requests.push(() => {
        const sign = part.detail ? size * 1.4 : 0;
        const w = measure.runs(runs) + sign;
        const tall = size * 1.25;
        const [x, y] = centre;
        const gap = rise + 7;
        const outer = centre[0] <= padLeft + 1 ? -1 : 1;
        const sides: [number, number][] = upright
          ? [outer, -outer].flatMap((side): [number, number][] =>
              [0, -18, 18].map((dy) => [side > 0 ? x + gap : x - gap - w, y - tall / 2 + dy]),
            )
          : [
              [x - w / 2, y - gap - tall],
              [x - w / 2, y + gap],
              [x + 14, y - gap - tall],
              [x - w - 14, y - gap - tall],
              [x + 14, y + gap],
              [x - w - 14, y + gap],
            ];
        const box = placer.place(key, w, tall, sides)!;
        if (runs.length)
          labels.push(
            s(
              'text',
              {
                x: round(box.x),
                y: round(box.y + tall * 0.78),
                class: 'mcf-label',
                ...(part.detail && { 'data-for': key }),
              },
              ...spans(runs, size),
            ),
          );
        if (part.detail) labels.push(signOf(box.x + w - size * 0.56, box.y + tall / 2, size, key));
      });
    });
    requests.forEach((write) => write());
    const dots = [...meets]
      .filter(([, count]) => count >= 3)
      .map(([at]) => {
        const [x, y] = place(at.split(',').map(Number) as unknown as P);
        return s('circle', {
          cx: round(x),
          cy: round(y),
          r: 3.6,
          class: 'mcf-filled mcf-circuit-part',
        });
      });
    this.svg.setAttribute('viewBox', `0 0 ${round(width)} ${round(height)}`);
    this.svg.setAttribute('width', String(round(width)));
    this.svg.setAttribute('height', String(round(height)));
    this.surface.draw([...shapes, ...dots, s('g', { class: 'mcf-labels' }, ...labels)]);
  }

  list(): HTMLElement {
    const { document, labels } = this.context;
    const { components } = this.source;
    const name = (k: number) =>
      `${this.kind(components[k]!)}${components[k]!.label ? ` ${labelText(components[k]!.label!)}` : ''}`;
    // Wires join places: two components are connected when a chain of wires links their ends.
    const parent = new Map<string, string>();
    const root = (p: string): string => {
      const up = parent.get(p) ?? p;
      return up === p ? p : root(up);
    };
    for (const { type, from, to } of components)
      if (type === 'wire') parent.set(root(from!.join()), root(to!.join()));
    const places = components.map(({ from, to, at }) =>
      (at ? [at] : [from!, to!]).map((p) => root(p.join())),
    );
    return el(
      document,
      'ul',
      {},
      ...components.flatMap((part, k) => {
        if (part.type === 'wire' && !part.label && !part.detail) return [];
        const runs = this.runs(k);
        let text = `${this.kind(part)}${runs.length ? ` ${runs.map((run) => run.text).join('')}` : ''}`;
        if (part.type === 'switch')
          text += ` (${this.compiled.components[k]!.closed!() === 1 ? labels.closed : labels.open})`;
        const near = components.flatMap((other, n) =>
          n !== k && other.type !== 'wire' && places[n]!.some((p) => places[k]!.includes(p))
            ? [name(n)]
            : [],
        );
        if (near.length) text += `, ${fill(labels.connectedTo, { names: near.join(', ') })}`;
        const item = el(document, 'li', {}, text);
        if (part.detail) {
          const detail = el(document, 'div', { class: 'mcf-list-detail' });
          this.context.rich(detail, part.detail, false);
          item.append(detail);
        }
        return [item];
      }),
    );
  }
}
