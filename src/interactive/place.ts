/** Text inside drawings: measuring, drawing runs, and finding a free place for labels. */
import { parseLabel, type Run } from './label.js';
import { s, type V } from './vdom.js';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const SCRIPT_SIZE = 0.74;

export class Measure {
  private readonly context: CanvasRenderingContext2D | null;
  private readonly known = new Map<string, number>();
  size = 14;
  private font = '';
  constructor(document: Document) {
    this.context = document.createElement('canvas').getContext('2d');
  }
  /** Reads the font that the style sheet gives to `element`. True when it changed. */
  read(element: Element): boolean {
    const style = element.ownerDocument.defaultView!.getComputedStyle(element);
    const size = parseFloat(style.fontSize) || 14;
    if (size === this.size && style.fontFamily === this.font) return false;
    this.size = size;
    this.font = style.fontFamily;
    this.known.clear();
    return true;
  }
  text(text: string, scale = 1, strong = false): number {
    const key = `${strong ? 's' : ''}${scale}|${text}`;
    let width = this.known.get(key);
    if (width === undefined) {
      if (this.context) {
        this.context.font = `${strong ? 600 : 400} ${this.size * scale}px ${this.font || 'sans-serif'}`;
        width = this.context.measureText(text).width;
      } else width = text.length * this.size * scale * 0.55;
      if (this.known.size > 2000) this.known.clear();
      this.known.set(key, width);
    }
    return width;
  }
  runs(runs: readonly Run[], strong = false): number {
    return runs.reduce(
      (total, { text, script }) =>
        total + this.text(text, script === 'base' ? 1 : SCRIPT_SIZE, strong),
      0,
    );
  }
}

/** The runs of a label as `tspan` elements. */
export function spans(runs: readonly Run[], size: number): V[] {
  let shift = 0;
  return runs.map(({ text, script }) => {
    const target = script === 'sub' ? size * 0.2 : script === 'sup' ? -size * 0.36 : 0;
    const dy = target - shift;
    shift = target;
    return s(
      'tspan',
      {
        ...(dy && { dy: round(dy) }),
        ...(script !== 'base' && { 'font-size': `${SCRIPT_SIZE * 100}%` }),
      },
      text,
    );
  });
}
export const round = (value: number): number => Math.round(value * 10) / 10;

/** Label text with an optional value: `label = value unit`. */
export function withValue(label: string, value?: string, unit?: string): Run[] {
  const runs = parseLabel(label);
  if (value === undefined) return runs;
  const tail = ` = ${value}${unit ? `\u202f${unit}` : ''}`;
  const last = runs.at(-1);
  return last?.script === 'base'
    ? [...runs.slice(0, -1), { ...last, text: last.text + tail }]
    : [...runs, { text: tail, script: 'base' }];
}

/** Keeps labels apart from each other and, where possible, from curves and points. */
export class Placer {
  private taken: Box[] = [];
  private dots: number[] = [];
  private readonly last = new Map<string, number>();
  private bounds: Box = { x: 0, y: 0, w: 0, h: 0 };

  begin(bounds: Box): void {
    this.bounds = bounds;
    this.taken = [];
    this.dots = [];
  }
  /** Reserves a box. */
  take(box: Box): void {
    this.taken.push(box);
  }
  /** Points `x, y, x, y, ...` that a label should not cover. */
  avoid(points: readonly number[]): void {
    for (const value of points) this.dots.push(value);
  }
  /**
   * Chooses among positions of the top left corner, the first being the preferred one. An
   * optional label that would cover another one gets no place.
   */
  place(
    key: string,
    w: number,
    h: number,
    candidates: readonly (readonly [number, number])[],
    optional = false,
  ): Box | null {
    const { bounds, taken, dots, last } = this;
    let best: Box | null = null;
    let bestScore = Infinity;
    let bestIndex = 0;
    let bestCovers = 0;
    candidates.forEach(([x, y], index) => {
      const box = { x, y, w, h };
      const outside =
        Math.max(0, bounds.x - x) +
        Math.max(0, x + w - bounds.x - bounds.w) +
        Math.max(0, bounds.y - y) +
        Math.max(0, y + h - bounds.y - bounds.h);
      let covers = 0;
      for (const other of taken) covers += overlap(box, other);
      let score = index * 1.2 + outside * 4 + covers * 1.5 - (last.get(key) === index ? 4 : 0);
      if (score >= bestScore) return;
      for (let k = 0; k < dots.length; k += 2)
        if (dots[k]! > x - 1 && dots[k]! < x + w + 1 && dots[k + 1]! > y && dots[k + 1]! < y + h)
          score += 4;
      if (score < bestScore) {
        best = box;
        bestScore = score;
        bestIndex = index;
        bestCovers = covers + outside * h;
      }
    });
    const chosen = best as Box | null;
    if (!chosen || (optional && (bestCovers > 4 || bestScore > 14 + bestIndex))) return null;
    last.set(key, bestIndex);
    chosen.x = clamp(chosen.x, bounds.x, bounds.x + bounds.w - w);
    chosen.y = clamp(chosen.y, bounds.y, bounds.y + bounds.h - h);
    taken.push(chosen);
    return chosen;
  }
}
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Positions of a `w` by `h` box around a point at distance `gap`. */
export function around(
  x: number,
  y: number,
  w: number,
  h: number,
  gap: number,
): [number, number][] {
  const near = gap * 0.7;
  return [
    [x + near, y - near - h],
    [x - near - w, y - near - h],
    [x + near, y + near],
    [x - near - w, y + near],
    [x - w / 2, y - gap - h],
    [x + gap, y - h / 2],
    [x - gap - w, y - h / 2],
    [x - w / 2, y + gap],
    [x + 2 * gap, y - 2 * gap - h],
    [x - 2 * gap - w, y - 2 * gap - h],
    [x + 2 * gap, y + 2 * gap],
    [x - 2 * gap - w, y + 2 * gap],
  ];
}
