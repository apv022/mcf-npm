/** The `flow` view (Section 29.3): boxes and arrows, placed by `layout`. */
import { labelText, parseLabel, type Run } from './label.js';
import { fill } from './labels.js';
import { layout } from './layout.js';
import type { CompiledView } from './model.js';
import { round, spans, type Measure } from './place.js';
import { head, signOf } from './plane.js';
import type { FlowNode, FlowSource } from './types.js';
import { el, s, Surface, type V } from './vdom.js';
import type { View, ViewContext } from './view.js';

interface Shaped {
  lines: Run[][];
  w: number;
  h: number;
}

export class FlowView implements View {
  readonly element: HTMLElement;
  private readonly surface: Surface;
  private readonly svg: SVGSVGElement;
  private readonly source: FlowSource;

  constructor(
    private readonly context: ViewContext,
    readonly compiled: CompiledView,
  ) {
    this.source = compiled.source as FlowSource;
    this.element = context.document.createElement('div');
    this.element.className = 'mcf-drawing mcf-scroll';
    this.svg = context.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'mcf-svg mcf-flow');
    this.surface = new Surface(this.svg);
    this.element.append(this.svg);
    const open = (event: Event) => {
      const target = event.target as Element;
      const key =
        target.closest('[data-key]')?.getAttribute('data-key') ??
        target.closest('[data-for]')?.getAttribute('data-for');
      const node = this.source.nodes.find(({ id }) => key === `n-${id}`);
      if (!node?.detail) return false;
      context.toggle(this, key!, labelText(node.text), node.detail);
      return true;
    };
    this.svg.addEventListener('click', open);
    this.svg.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && open(event)) event.preventDefault();
    });
  }

  private shapeOf(node: FlowNode, limit: number): Shaped {
    const { measure } = this.context;
    const size = measure.size;
    const strong = node.emphasis === 'strong';
    const lines = wrap(parseLabel(node.text), limit, measure, strong);
    const w = Math.max(...lines.map((line) => measure.runs(line, strong)), size * 2);
    const h = lines.length * size * 1.35;
    if (node.shape === 'decision') return { lines, w: w * 1.7 + size, h: h * 2.3 + size * 0.6 };
    if (node.shape === 'data') return { lines, w: w + size * 3.4, h: h + size * 1.2 };
    return { lines, w: w + size * (node.shape === 'terminal' ? 2.6 : 1.8), h: h + size * 1.2 };
  }

  draw(available: number): void {
    const { measure } = this.context;
    const size = measure.size;
    const { nodes, edges } = this.source;
    const index = new Map(nodes.map(({ id }, k) => [id, k]));
    const labels = edges.map(({ label }) =>
      label ? wrap(parseLabel(label), size * 9, measure) : [],
    );
    const attempt = (across: boolean, limit: number, gap = 1.6) => {
      const shapes = nodes.map((node) => this.shapeOf(node, limit));
      const result = layout(
        shapes.map(({ w, h }) => (across ? { breadth: h, depth: w } : { breadth: w, depth: h })),
        edges.map(({ from, to }, k) => {
          const w = Math.max(0, ...labels[k]!.map((line) => measure.runs(line)));
          const h = labels[k]!.length * size * 1.3;
          return {
            from: index.get(from)!,
            to: index.get(to)!,
            ...(across ? { breadth: h, depth: w && w + 10 } : { breadth: w, depth: h && h + 6 }),
          };
        }),
        across ? size * 1.8 : size * gap,
        across ? size * 3 : size * 2.4,
      );
      const loops = edges.some(({ from, to }) => from === to) ? size * 3 : 0;
      return {
        across,
        shapes,
        result,
        width: (across ? result.depth : result.breadth) + loops + 4,
        height: (across ? result.breadth : result.depth) + loops / 2 + 4,
      };
    };
    // Prefer the authored direction; on a narrow screen the graph runs down in narrower boxes.
    const right = this.source.direction === 'right';
    const attempts: [boolean, number, number?][] = [
      [right, size * 13],
      [right, size * 9.5],
      ...(right ? ([[false, size * 13]] as [boolean, number][]) : []),
      [false, size * 9.5],
      [false, size * 7, 0.9],
      [false, size * 5.5, 0.9],
    ];
    let chosen = attempt(...attempts[0]!);
    for (const next of attempts.slice(1)) {
      if (chosen.width <= available) break;
      const other = attempt(...next);
      if (other.width < chosen.width) chosen = other;
    }
    const { across, shapes, result } = chosen;
    const at = ({ along, across: level }: { along: number; across: number }): [number, number] =>
      across ? [level + 2, along + 2] : [along + 2, level + 2];

    const drawn: V[] = [];
    const texts: V[] = [];
    const tags: Tag[] = [];
    // Labels can reach further than the boxes.
    let low = 0;
    let high = chosen.width;
    edges.forEach((edge, k) => {
      const from = index.get(edge.from)!;
      const to = index.get(edge.to)!;
      const line = `mcf-line mcf-edge mcf-${edge.line ?? 'solid'}`;
      let place: [number, number] | null = null;
      // Labels of edges between the same two nodes stand on the outer sides of the pair.
      let anchor: 'start' | 'middle' | 'end' = 'middle';
      if (from === to) {
        const [x, y] = at(result.nodes[from]!);
        const { w } = shapes[from]!;
        const x0 = x + w / 2;
        const reach = size * 1.8;
        drawn.push(
          s('path', {
            d: `M${round(x0 - 2)} ${round(y - 6)}C${round(x0 + reach)} ${round(y - 18)} ${round(x0 + reach)} ${round(y + 18)} ${round(x0 + 7)} ${round(y + 7)}`,
            class: line,
          }),
          s('path', { d: head([x0, y + 6], -1, -0.1, 9), class: 'mcf-head mcf-edge' }),
        );
        place = [
          x0 + reach + 2 + Math.max(0, ...labels[k]!.map((l) => measure.runs(l))) / 2,
          y - size,
        ];
      } else {
        const points = result.edges[k]!.map(at);
        const twins = edges
          .map((other, n) => ({ other, n }))
          .filter(
            ({ other }) =>
              [other.from, other.to].sort().join() === [edge.from, edge.to].sort().join(),
          );
        const turn =
          twins.length > 1 ? twins.findIndex(({ n }) => n === k) - (twins.length - 1) / 2 : 0;
        const bend = turn * size * 1.7;
        // Ends sit on the outlines, in the direction of the next point.
        if (turn)
          points.splice(1, 0, [
            (points[0]![0] + points.at(-1)![0]) / 2 + (across ? 0 : bend),
            (points[0]![1] + points.at(-1)![1]) / 2 + (across ? bend : 0),
          ]);
        const start = edgeOf(points[0]!, points[1]!, shapes[from]!, nodes[from]!, across, bend / 2);
        const end = edgeOf(
          points.at(-1)!,
          points.at(-2)!,
          shapes[to]!,
          nodes[to]!,
          across,
          bend / 2,
        );
        points[0] = start;
        points[points.length - 1] = end;
        const { d, ux, uy } = curve(points, across);
        const tip = end;
        drawn.push(
          s('path', { d, class: line }),
          s('path', { d: head(tip, ux, uy, 9), class: 'mcf-head mcf-edge' }),
        );
        if (labels[k]!.length) {
          const spot = result.labels[k]!;
          const [x, y] = at(spot);
          if (across)
            place = [x, y + bend * 1.1 + (Math.sign(turn) * (labels[k]!.length + 0.2) * size) / 2];
          else {
            place = [x + bend * 0.75 + Math.sign(turn) * 7, y];
            if (turn) anchor = turn < 0 ? 'end' : 'start';
          }
        }
      }
      if (place && labels[k]!.length) {
        const w = Math.max(...labels[k]!.map((runs) => measure.runs(runs)));
        const shift = anchor === 'end' ? -w / 2 : anchor === 'start' ? w / 2 : 0;
        tags.push({ k, x: place[0] + shift, y: place[1], w, h: labels[k]!.length * size * 1.25 });
      }
    });
    separate(tags, size * 0.6);
    for (const { k, x, y, w } of tags) {
      low = Math.min(low, x - w / 2);
      high = Math.max(high, x + w / 2);
      labels[k]!.forEach((runs, n, all) =>
        texts.push(
          s(
            'text',
            {
              x: round(x),
              y: round(y + (n - (all.length - 1) / 2) * size * 1.25 + size * 0.33),
              class: 'mcf-label mcf-edge-label',
              'text-anchor': 'middle',
            },
            ...spans(runs, size),
          ),
        ),
      );
    }
    nodes.forEach((node, k) => {
      const [x, y] = at(result.nodes[k]!);
      const { lines, w, h } = shapes[k]!;
      const key = `n-${node.id}`;
      const strong = node.emphasis === 'strong';
      const content = [
        s('path', {
          d: outline(node.shape ?? 'process', x, y, w, h, size),
          class: `mcf-node mcf-s${node.series ?? 1} mcf-${node.emphasis ?? 'normal'}${node.series ? ' mcf-node-series' : ''}`,
        }),
        ...lines.map((runs, n) =>
          s(
            'text',
            {
              x: round(x),
              y: round(y + (n - (lines.length - 1) / 2) * size * 1.35 + size * 0.34),
              class: `mcf-label mcf-node-text${strong ? ' mcf-label-strong' : ''}`,
              'text-anchor': 'middle',
            },
            ...spans(runs, size),
          ),
        ),
      ];
      drawn.push(
        node.detail
          ? s(
              'g',
              {
                key,
                class: 'mcf-active',
                'data-key': key,
                tabindex: 0,
                role: 'button',
                'aria-expanded': String(this.context.open(this) === key),
                'aria-label': fill(this.context.labels.details, { name: labelText(node.text) }),
              },
              ...content,
              signOf(
                x + w / 2 - (node.shape === 'decision' ? w * 0.22 : size * 0.2),
                y - h / 2 + (node.shape === 'decision' ? h * 0.22 : size * 0.2),
                size,
                key,
              ),
            )
          : s('g', { key }, ...content),
      );
    });
    const extra = Math.max(0, size);
    const width = high - low + extra;
    const height = chosen.height + extra;
    this.svg.setAttribute(
      'viewBox',
      `${round(low - extra / 2)} ${round(-extra / 2)} ${round(width)} ${round(height)}`,
    );
    // A little too wide is drawn smaller; what does not fit then scrolls.
    const scale = Math.max(0.8, Math.min(1, available / width));
    this.svg.setAttribute('width', String(round(width * scale)));
    this.svg.setAttribute('height', String(round(height * scale)));
    const wide = width * scale > available + 1;
    this.element.toggleAttribute('data-wide', wide);
    if (wide) this.element.setAttribute('tabindex', '0');
    else this.element.removeAttribute('tabindex');
    this.surface.draw([...drawn, s('g', { class: 'mcf-labels' }, ...texts)]);
  }

  list(): HTMLElement {
    const { document, labels } = this.context;
    const { nodes, edges } = this.source;
    const name = (id: string) => labelText(nodes.find((node) => node.id === id)!.text);
    return el(
      document,
      'ol',
      {},
      ...nodes.map((node) => {
        const item = el(document, 'li', {}, labelText(node.text));
        const out = edges.filter(({ from }) => from === node.id);
        if (out.length)
          item.append(
            ` ${out
              .map(({ to, label }) => `→ ${name(to)}${label ? ` (${labelText(label)})` : ''}`)
              .join('; ')}`,
          );
        if (node.detail) {
          const detail = el(document, 'div', { class: 'mcf-list-detail' });
          this.context.rich(detail, node.detail, false);
          item.append(detail);
        }
        item.setAttribute('data-node', node.id);
        void labels;
        return item;
      }),
    );
  }
}

/** The label of an edge, by its centre. */
interface Tag {
  k: number;
  x: number;
  y: number;
  w: number;
  h: number;
}
/** Moves labels that stand on each other apart along the row, keeping their order. */
function separate(tags: Tag[], gap: number): void {
  const row = [...tags].sort((a, b) => a.x - b.x);
  for (let round = 0; round < 8; round++) {
    let moved = false;
    for (let i = 0; i < row.length; i++)
      for (let j = i + 1; j < row.length; j++) {
        const [a, b] = [row[i]!, row[j]!];
        const missing = (a.w + b.w) / 2 + gap - (b.x - a.x);
        if (missing < 0.5 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2) continue;
        a.x -= missing / 2;
        b.x += missing / 2;
        moved = true;
      }
    if (!moved) return;
  }
}

/** Breaks runs at spaces so that lines stay below `limit` where possible. */
export function wrap(
  runs: readonly Run[],
  limit: number,
  measure: Measure,
  strong = false,
): Run[][] {
  const words: Run[][] = [[]];
  for (const { text, script } of runs)
    if (script !== 'base') words.at(-1)!.push({ text, script });
    else
      text.split(/\s+/).forEach((word, k) => {
        if (k) words.push([]);
        if (word) words.at(-1)!.push({ text: word, script });
      });
  const lines: Run[][] = [];
  let width = 0;
  const blank = measure.text(' ', 1, strong);
  for (const word of words.filter((word) => word.length)) {
    const w = measure.runs(word, strong);
    const line = lines.at(-1);
    if (line && width + blank + w <= limit) {
      line.push({ text: ' ', script: 'base' }, ...word);
      width += blank + w;
    } else {
      lines.push([...word]);
      width = w;
    }
  }
  // Neighbouring plain runs are one, for fewer elements.
  return lines.map((line) =>
    line.reduce<Run[]>((all, run) => {
      const last = all.at(-1);
      if (last?.script === 'base' && run.script === 'base') last.text += run.text;
      else all.push({ ...run });
      return all;
    }, []),
  );
}

function outline(shape: string, x: number, y: number, w: number, h: number, size: number): string {
  const [l, r, t, b] = [x - w / 2, x + w / 2, y - h / 2, y + h / 2].map(round) as [
    number,
    number,
    number,
    number,
  ];
  const [cx, cy] = [round(x), round(y)];
  if (shape === 'decision') return `M${cx} ${t}L${r} ${cy}L${cx} ${b}L${l} ${cy}Z`;
  if (shape === 'data') {
    const k = round(size * 0.9);
    return `M${round(l + k)} ${t}H${r}L${round(r - k)} ${b}H${l}Z`;
  }
  const c = round(shape === 'terminal' ? Math.min(h / 2, size * 1.6) : 5);
  return `M${round(l + c)} ${t}H${round(r - c)}Q${r} ${t} ${r} ${round(t + c)}V${round(b - c)}Q${r} ${b} ${round(r - c)} ${b}H${round(l + c)}Q${l} ${b} ${l} ${round(b - c)}V${round(t + c)}Q${l} ${t} ${round(l + c)} ${t}Z`;
}

/** The point where an edge leaves a box: on the side that faces the next layer. */
function edgeOf(
  [x, y]: [number, number],
  [nx, ny]: [number, number],
  { w, h }: Shaped,
  { shape }: FlowNode,
  across: boolean,
  shift: number,
): [number, number] {
  if (across) {
    const side = nx >= x ? 1 : -1;
    const dy = clamp((ny - y) * 0.15 + shift, h * 0.3);
    return [x + side * (w / 2) * (shape === 'decision' ? 1 - Math.abs(dy) / (h / 2) : 1), y + dy];
  }
  const side = ny >= y ? 1 : -1;
  const dx = clamp((nx - x) * 0.25 + shift, w * 0.34);
  return [x + dx, y + side * (h / 2) * (shape === 'decision' ? 1 - Math.abs(dx) / (w / 2) : 1)];
}
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

/** A smooth line through points, leaving and arriving across the layers. */
function curve(points: [number, number][], across: boolean): { d: string; ux: number; uy: number } {
  const axis = across ? 0 : 1;
  let d = `M${round(points[0]![0])} ${round(points[0]![1])}`;
  let ux = 0;
  let uy = 0;
  for (let k = 1; k < points.length; k++) {
    const p = points[k - 1]!;
    const q = points[k]!;
    const span = q[axis] - p[axis];
    const c1: [number, number] = [...p];
    const c2: [number, number] = [...q];
    c1[axis] += span * 0.4;
    c2[axis] -= span * 0.4;
    let last = q;
    if (k === points.length - 1) {
      const length = Math.hypot(q[0] - c2[0], q[1] - c2[1]) || 1;
      // Aim a little along the chord, so that steep edges do not end in a hook.
      const chord = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      ux = (q[0] - c2[0]) / length + (0.5 * (q[0] - p[0])) / chord;
      uy = (q[1] - c2[1]) / length + (0.5 * (q[1] - p[1])) / chord;
      const size = Math.hypot(ux, uy) || 1;
      ux /= size;
      uy /= size;
      last = [q[0] - ux * 7, q[1] - uy * 7];
      c2[0] = last[0] - ux * Math.abs(span) * 0.35;
      c2[1] = last[1] - uy * Math.abs(span) * 0.35;
    }
    d += `C${[...c1, ...c2, ...last].map(round).join(' ')}`;
  }
  return { d, ux, uy };
}
