/** Turning functions into polylines in pixels. */
export type Pixel = [number, number];
/** One polyline as `x, y, x, y, ...`. */
export type Line = number[];

const FAR = 1e5;
export const bound = (value: number): number => Math.max(-FAR, Math.min(FAR, value));

export interface TraceArea {
  width: number;
  height: number;
}

/**
 * Samples `point` over [0, 1], densely where the curve bends, and breaks the line where it is
 * undefined or jumps.
 */
export function trace(
  point: (u: number) => Pixel | null,
  samples: number,
  area: TraceArea,
  /** Height of a jump within a tiny interval that breaks the line. */
  jump = area.height,
): Line[] {
  const lines: Line[] = [];
  let line: Line = [];
  let budget = 6000;
  const at = (u: number): Pixel | null => {
    budget--;
    const p = point(u);
    return p && p[0] === p[0] && p[1] === p[1] ? [bound(p[0]), bound(p[1])] : null;
  };
  const cut = () => {
    if (line.length > 2) lines.push(line);
    line = [];
  };
  const add = ([x, y]: Pixel) => line.push(x, y);
  const beyond = (p: Pixel, q: Pixel) =>
    (p[1] < -20 && q[1] < -20) ||
    (p[1] > area.height + 20 && q[1] > area.height + 20) ||
    (p[0] < -20 && q[0] < -20) ||
    (p[0] > area.width + 20 && q[0] > area.width + 20);
  const join = (a: number, p: Pixel | null, b: number, q: Pixel | null, depth: number) => {
    if (!p && !q) return;
    const middle = (a + b) / 2;
    if (!p || !q) {
      if (depth < 14 && budget > 0) {
        const m = at(middle);
        join(a, p, middle, m, depth + 1);
        join(middle, m, b, q, depth + 1);
      } else if (q) {
        cut();
        add(q);
      } else cut();
      return;
    }
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const length = Math.hypot(dx, dy);
    if (length > 3 && budget > 0 && depth < 10 && !beyond(p, q)) {
      const m = at(middle);
      const bend = m
        ? Math.abs((m[0] - p[0]) * dy - (m[1] - p[1]) * dx) / length +
          Math.max(0, Math.hypot(m[0] - p[0], m[1] - p[1]) - length)
        : Infinity;
      if (bend > 0.15 || length > area.height / 3) {
        join(a, p, middle, m, depth + 1);
        join(middle, m, b, q, depth + 1);
        return;
      }
    }
    if (Math.abs(dy) > jump && depth >= 8) {
      cut();
      add(q);
      return;
    }
    if (Math.abs(dy) > area.height * 3 && depth >= 1 && budget <= 0) {
      cut();
      add(q);
      return;
    }
    add(q);
  };
  let u = 0;
  let p = at(0);
  if (p) add(p);
  for (let k = 1; k <= samples; k++) {
    const next = k / samples;
    const q = at(next);
    join(u, p, next, q, 0);
    u = next;
    p = q;
  }
  cut();
  return lines;
}

/** Level curves of `values` on a grid of `columns` by `rows` points, joined into polylines. */
export function contour(
  values: Float64Array,
  columns: number,
  rows: number,
  level: number,
  place: (column: number, row: number) => Pixel,
): Line[] {
  // Crossing points are identified by the grid edge that they lie on.
  const across = columns * rows;
  const ends = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const list = ends.get(from);
      if (list) list.push(to);
      else ends.set(from, [to]);
    }
  };
  const above = (index: number) => values[index]! >= level;
  for (let row = 0; row + 1 < rows; row++)
    for (let column = 0; column + 1 < columns; column++) {
      const a = row * columns + column;
      const b = a + 1;
      const c = b + columns;
      const d = a + columns;
      const total = values[a]! + values[b]! + values[c]! + values[d]!;
      if (total !== total) continue;
      const crossed: number[] = [];
      if (above(a) !== above(b)) crossed.push(a);
      if (above(b) !== above(c)) crossed.push(across + b);
      if (above(d) !== above(c)) crossed.push(d);
      if (above(a) !== above(d)) crossed.push(across + a);
      if (crossed.length === 2) link(crossed[0]!, crossed[1]!);
      else if (crossed.length === 4) {
        const same = total / 4 >= level === above(a);
        link(crossed[0]!, crossed[same ? 1 : 3]!);
        link(crossed[2]!, crossed[same ? 3 : 1]!);
      }
    }
  const pixel = (edge: number): Pixel => {
    const vertical = edge >= across;
    const from = vertical ? edge - across : edge;
    const to = from + (vertical ? columns : 1);
    const share = (level - values[from]!) / (values[to]! - values[from]!);
    const [x0, y0] = place(from % columns, Math.floor(from / columns));
    const [x1, y1] = place(to % columns, Math.floor(to / columns));
    return [x0 + (x1 - x0) * share, y0 + (y1 - y0) * share];
  };
  const lines: Line[] = [];
  const walk = (start: number) => {
    const line: Line = [...pixel(start)];
    let edge = start;
    for (;;) {
      const next = ends.get(edge)?.pop();
      if (next === undefined) break;
      const back = ends.get(next)!;
      back.splice(back.indexOf(edge), 1);
      line.push(...pixel(next));
      edge = next;
    }
    if (line.length > 2) lines.push(line);
  };
  for (const [edge, list] of ends) if (list.length === 1) walk(edge);
  for (const [edge, list] of ends) while (list.length) walk(edge);
  return lines;
}

const digit = (value: number) => Math.round(value * 10) / 10;
export function pathOf(lines: readonly Line[], closed = false): string {
  let d = '';
  for (const line of lines) {
    for (let k = 0; k < line.length; k += 2)
      d += `${k ? 'L' : 'M'}${digit(line[k]!)} ${digit(line[k + 1]!)}`;
    if (closed) d += 'Z';
  }
  return d;
}
/** Cuts a straight line to a box; `null` when nothing is left. */
export function clipSegment(
  [x0, y0]: Pixel,
  [x1, y1]: Pixel,
  left: number,
  top: number,
  right: number,
  bottom: number,
): [Pixel, Pixel] | null {
  let a = 0;
  let b = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  for (const [p, q] of [
    [-dx, x0 - left],
    [dx, right - x0],
    [-dy, y0 - top],
    [dy, bottom - y0],
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) a = Math.max(a, r);
      else b = Math.min(b, r);
    }
  }
  return a > b
    ? null
    : [
        [x0 + a * dx, y0 + a * dy],
        [x0 + b * dx, y0 + b * dy],
      ];
}
/** Points along polylines every `gap` pixels, for keeping labels away. */
export function along(lines: readonly Line[], gap: number, area: TraceArea): number[] {
  const points: number[] = [];
  for (const line of lines) {
    let rest = 0;
    for (let k = 2; k < line.length; k += 2) {
      const [x0, y0, x1, y1] = line.slice(k - 2, k + 2) as [number, number, number, number];
      const length = Math.hypot(x1 - x0, y1 - y0);
      if (length > 4 * (area.width + area.height)) continue;
      for (let at = gap - rest; at <= length; at += gap)
        points.push(x0 + ((x1 - x0) * at) / length, y0 + ((y1 - y0) * at) / length);
      rest = (rest + length) % gap;
    }
  }
  return points;
}
