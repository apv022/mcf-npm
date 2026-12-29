/** The `space` view (Section 29.2): an orthographic scene that can be turned. */
import { decimalsOf, formatFixed, formatNumber, multiples, niceStep } from './format.js';
import { labelText, parseLabel, type Run } from './label.js';
import { fill } from './labels.js';
import { TIME, valueOf, type CompiledMark, type CompiledView } from './model.js';
import { around, Placer, round, spans, withValue } from './place.js';
import { head, marker, signOf, stops } from './plane.js';
import type { AxisSource, MarkSource, SpaceSource } from './types.js';
import { h, s, Surface, type V } from './vdom.js';
import { plainStart, type DataTable, type View, type ViewContext } from './view.js';

type P3 = [number, number, number];
/** A piece of the scene; pieces are painted from the back to the front. */
interface Part {
  depth: number;
  draw: V;
}
/** What a mark looks like before it is projected. */
interface Solid {
  mark: MarkSource;
  key: string;
  runs: Run[];
  faces?: { points: P3[]; shade: number }[];
  lines?: P3[][];
  arrow?: [P3, P3];
  polygon?: P3[];
  point?: P3;
  text?: P3;
}
const GRID = 22;
const DEGREE = Math.PI / 180;

export class SpaceView implements View {
  readonly element: HTMLElement;
  private readonly svg: SVGSVGElement;
  private readonly surface: Surface;
  private readonly legend: Surface;
  private readonly source: SpaceSource;
  private readonly placer = new Placer();
  private azimuth = 0;
  private elevation = 0;
  private solids: { signature: string; solids: Solid[] }[] = [];

  constructor(
    private readonly context: ViewContext,
    readonly compiled: CompiledView,
    index: number,
  ) {
    this.source = compiled.source as SpaceSource;
    const { document, labels } = context;
    this.element = document.createElement('div');
    this.element.className = 'mcf-drawing mcf-space';
    const list = document.createElement('ul');
    list.className = 'mcf-legend';
    list.setAttribute('aria-label', labels.legend);
    this.legend = new Surface(list);
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'mcf-svg mcf-scene');
    this.svg.setAttribute('id', `${context.prefix}-scene${index}`);
    this.surface = new Surface(this.svg);
    const buttons = document.createElement('div');
    buttons.className = 'mcf-turn';
    for (const [name, sign, da, de] of [
      [labels.turnLeft, '←', -15, 0],
      [labels.turnRight, '→', 15, 0],
      [labels.tiltUp, '↑', 0, 10],
      [labels.tiltDown, '↓', 0, -10],
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'mcf-button mcf-icon';
      button.setAttribute('aria-label', name);
      button.title = name;
      button.textContent = sign;
      button.addEventListener('click', () => this.turn(da, de));
      buttons.append(button);
    }
    const help = document.createElement('span');
    help.className = 'mcf-hint';
    help.textContent = labels.turnHelp;
    buttons.append(help);
    this.element.append(list, this.svg, buttons);
    this.svg.setAttribute('tabindex', '0');
    this.svg.setAttribute('role', 'application');
    this.svg.setAttribute('aria-label', labels.turnHelp);
    this.reset();
    this.listen();
  }

  reset(): void {
    this.azimuth = this.source.camera?.azimuth ?? -60;
    this.elevation = this.source.camera?.elevation ?? 30;
  }
  private turn(azimuth: number, elevation: number) {
    this.azimuth = (this.azimuth + azimuth) % 360;
    this.elevation = Math.max(-90, Math.min(90, this.elevation + elevation));
    this.context.moved();
    this.context.redraw();
  }

  // ---- the scene

  private axes(): [AxisSource, AxisSource, AxisSource] {
    return [this.source.x, this.source.y, this.source.z];
  }
  /** Scales every axis into a box around the origin; similar ranges keep one common scale. */
  private box(): P3 {
    const spans = this.axes().map(({ minimum, maximum }) => maximum - minimum) as P3;
    const largest = Math.max(...spans);
    if (largest <= 2 * Math.min(...spans)) return spans.map((span) => span / largest) as P3;
    return [1, 1, 0.8];
  }

  private signature(mark: CompiledMark): string {
    const { program } = this.context;
    const values = program.parameters;
    let text = '';
    for (const use of mark.uses)
      text += use === TIME ? `|${program.stamp}` : `|${String(values[use])}`;
    return text || '-';
  }

  private build(mark: CompiledMark, k: number): Solid[] {
    const { program, labels } = this.context;
    const { slots } = program.machine;
    const { source, fields } = mark;
    const solids: Solid[] = [];
    const point = (name: string) => valueOf(fields[name]!) as P3;
    const read = (): P3 => [
      (fields['x'] as () => number)(),
      (fields['y'] as () => number)(),
      (fields['z'] as () => number)(),
    ];
    program.copies(mark, (index) => {
      const value = mark.value?.();
      const shown =
        value === undefined
          ? undefined
          : Number.isFinite(value)
            ? formatNumber(value)
            : labels.undefined;
      const solid: Solid = {
        mark: source,
        key: index === null ? `m${k}` : `m${k}.${index}`,
        runs: source.label
          ? withValue(source.label, shown, source.unit)
          : source.text
            ? withValue(source.text, shown, source.unit)
            : [],
      };
      switch (source.type) {
        case 'surface': {
          const domain = fields['domain'] as
            { x: readonly (() => number)[]; y: readonly (() => number)[] } | undefined;
          const range = (name: 'x' | 'y') => {
            const list = domain?.[name]?.map((part) => part());
            return list ?? [this.source[name].minimum, this.source[name].maximum];
          };
          const [x0, x1] = range('x') as [number, number];
          const [y0, y1] = range('y') as [number, number];
          const f = fields['expression'] as () => number;
          program.machine.charge((GRID + 1) ** 2);
          const nodes: P3[] = [];
          for (let row = 0; row <= GRID; row++)
            for (let column = 0; column <= GRID; column++) {
              const x = x0 + ((x1 - x0) * column) / GRID;
              const y = y0 + ((y1 - y0) * row) / GRID;
              slots[mark.slots[0]!] = x;
              slots[mark.slots[1]!] = y;
              nodes.push([x, y, f()]);
            }
          const { minimum, maximum } = this.source.z;
          solid.faces = [];
          for (let row = 0; row < GRID; row++)
            for (let column = 0; column < GRID; column++) {
              const at = row * (GRID + 1) + column;
              const corners = [at, at + 1, at + GRID + 2, at + GRID + 1].map((n) => nodes[n]!);
              const inside = corners.filter(([, , z]) => z >= minimum && z <= maximum).length;
              if (!corners.every((corner) => corner.every((c) => c === c)) || !inside) continue;
              // Light from the upper left; the faces of the box space decide.
              const [a, b, , d] = corners as [P3, P3, P3, P3];
              const [ux, uy, uz] = this.unit(b, a);
              const [vx, vy, vz] = this.unit(d, a);
              const nx = uy * vz - uz * vy;
              const ny = uz * vx - ux * vz;
              const nz = ux * vy - uy * vx;
              const size = Math.hypot(nx, ny, nz) || 1;
              const light = Math.abs((-0.45 * nx - 0.35 * ny + 0.82 * nz) / size);
              solid.faces.push({
                points: corners.map(([x, y, z]) => [x, y, Math.max(minimum, Math.min(maximum, z))]),
                shade: Math.max(0, Math.min(7, Math.round(light * 7))),
              });
            }
          break;
        }
        case 'curve': {
          const [a, b] = valueOf(fields['domain']!) as [number, number];
          solid.lines = [[]];
          for (let n = 0; n <= 160; n++) {
            slots[mark.slots[0]!] = a + ((b - a) * n) / 160;
            const p = read();
            if (p.every((c) => c === c)) solid.lines.at(-1)!.push(p);
            else solid.lines.push([]);
          }
          break;
        }
        case 'trajectory': {
          const last = program.cursor;
          const every = Math.max(1, Math.floor(last / 400));
          solid.lines = [[]];
          for (let n = 0; n <= last; n = n === last ? last + 1 : Math.min(last, n + every)) {
            program.seek(n);
            const p = read();
            if (p.every((c) => c === c)) solid.lines.at(-1)!.push(p);
            else solid.lines.push([]);
          }
          program.seek(last);
          break;
        }
        case 'point':
          solid.point = read();
          break;
        case 'segment':
          solid.lines = [this.divide(point('from'), point('to'))];
          break;
        case 'arrow':
          solid.arrow = [point('from'), point('to')];
          break;
        case 'polygon':
          solid.polygon = valueOf(fields['points']!) as P3[];
          break;
        case 'text':
          solid.text = point('at');
          break;
      }
      const coordinates = [
        ...(solid.point ? [solid.point] : []),
        ...(solid.arrow ?? []),
        ...(solid.polygon ?? []),
        ...(solid.text ? [solid.text] : []),
        ...(source.type === 'segment' ? solid.lines![0]! : []),
      ];
      if (coordinates.every((p) => p.every((c) => c === c))) solids.push(solid);
    });
    return solids;
  }
  /** Straight lines are cut into pieces, so that a surface can hide a part of them. */
  private divide(p: P3, q: P3): P3[] {
    return Array.from({ length: 17 }, (_, n) => p.map((c, k) => c + ((q[k]! - c) * n) / 16) as P3);
  }
  /** The difference of two points in box units. */
  private unit(p: P3, q: P3): P3 {
    const box = this.box();
    return this.axes().map(
      ({ minimum, maximum }, k) => ((p[k]! - q[k]!) / (maximum - minimum)) * box[k]!,
    ) as P3;
  }

  draw(available: number): void {
    const { measure, prefix } = this.context;
    const size = measure.size;
    const width = Math.min(available, 640);
    const height = Math.min(420, Math.max(240, width * 0.72));
    const box = this.box();
    const axes = this.axes();
    const a = this.azimuth * DEGREE;
    const e = this.elevation * DEGREE;
    const [sinA, cosA, sinE, cosE] = [Math.sin(a), Math.cos(a), Math.sin(e), Math.cos(e)];
    // One scale for all angles, so that the scene does not breathe while it turns.
    const radius = Math.hypot(...box) / 2;
    const scale = Math.min(width - size * 6, height * 1.12 - size * 4) / (2 * radius);
    const project = (p: P3): P3 => {
      const [x, y, z] = p.map(
        (c, k) => ((c - axes[k]!.minimum) / (axes[k]!.maximum - axes[k]!.minimum) - 0.5) * box[k]!,
      ) as P3;
      return [
        width / 2 + scale * (-x * sinA + y * cosA),
        height / 2 - scale * (-x * sinE * cosA - y * sinE * sinA + z * cosE),
        // Toward the viewer is positive.
        x * cosE * cosA + y * cosE * sinA + z * sinE,
      ];
    };
    const parts: Part[] = [];
    const { placer } = this;
    placer.begin({ x: 2, y: 2, w: width - 4, h: height - 4 });
    const frame = this.frame(project, size, parts, width);
    const path = (points: readonly P3[], close = false) =>
      points.map(([x, y], k) => `${k ? 'L' : 'M'}${round(x)} ${round(y)}`).join('') +
      (close ? 'Z' : '');
    const texts: V[] = [];
    const legend: V[] = [];
    const requests: {
      runs: Run[];
      key: string;
      strong: boolean;
      at: P3;
      gap: number;
      opens: boolean;
    }[] = [];
    this.compiled.marks.forEach((mark, k) => {
      const signature = this.signature(mark);
      if (this.solids[k]?.signature !== signature)
        this.solids[k] = { signature, solids: this.build(mark, k) };
      for (const solid of this.solids[k]!.solids) {
        const { source } = mark;
        const look = `mcf-s${source.series ?? 1} mcf-${source.emphasis ?? 'normal'}`;
        const line = `${look} mcf-line mcf-${source.line ?? 'solid'}`;
        const opens = source.detail ? { 'data-key': solid.key } : {};
        const name = solid.runs.map(({ text }) => text).join('');
        const add = (depth: number, draw: V) => parts.push({ depth, draw });
        let anchor: P3 | null = null;
        for (const { points, shade } of solid.faces ?? []) {
          const corners = points.map(project);
          add(
            corners.reduce((sum, [, , d]) => sum + d, 0) / 4,
            s('path', {
              d: path(corners, true),
              class: `${look} mcf-face mcf-shade${shade}`,
              ...opens,
            }),
          );
        }
        for (const list of solid.lines ?? []) {
          const points = list.map(project);
          // In short runs: long enough for dashes, short enough to go behind a surface.
          const run = source.line && source.line !== 'solid' ? 8 : 3;
          for (let n = 0; n + 1 < points.length; n += run) {
            const piece = points.slice(n, n + run + 1);
            add(
              piece.reduce((sum, [, , d]) => sum + d, 0) / piece.length + 0.045,
              s('path', { d: path(piece), class: line, ...opens }),
            );
          }
          anchor ??= points.at(-1) ?? null;
        }
        if (solid.arrow) {
          const [p, q] = solid.arrow.map(project) as [P3, P3];
          const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (length > 1) {
            const [ux, uy] = [(q[0] - p[0]) / length, (q[1] - p[1]) / length];
            const cap = Math.min(12, length * 0.6);
            const neck: P3 = [q[0] - ux * cap * 0.8, q[1] - uy * cap * 0.8, q[2]];
            const shaft = this.divide(p, neck);
            for (let n = 0; n < 16; n += 4)
              add(
                shaft[n + 2]![2] + 0.045,
                s('path', { d: path(shaft.slice(n, n + 5)), class: line, ...opens }),
              );
            add(
              q[2] + 0.05,
              s('path', {
                d: head([q[0], q[1]], ux, uy, cap),
                class: `${look} mcf-head`,
                ...opens,
              }),
            );
          }
          anchor = q;
        }
        if (solid.polygon) {
          const points = solid.polygon.map(project);
          const depth = points.reduce((sum, [, , d]) => sum + d, 0) / points.length;
          if (source.fill)
            add(
              depth,
              s('path', {
                d: path(points, true),
                class: `${look} mcf-wash mcf-wash-solid`,
                ...opens,
              }),
            );
          add(depth + 0.01, s('path', { d: path(points, true), class: line, ...opens }));
          anchor = [
            points.reduce((sum, [x]) => sum + x, 0) / points.length,
            points.reduce((sum, [, y]) => sum + y, 0) / points.length,
            depth,
          ];
        }
        if (solid.point) {
          const p = project(solid.point);
          const r = source.emphasis === 'strong' ? 6.5 : 5;
          add(
            p[2] + 0.06,
            s('path', {
              d: marker(source.series ?? 1, p[0], p[1], r),
              class: `${look} mcf-dot`,
              ...opens,
            }),
          );
          placer.take({ x: p[0] - r, y: p[1] - r, w: 2 * r, h: 2 * r });
          anchor = p;
        }
        if (solid.text) anchor = project(solid.text);
        if (solid.faces) {
          if (solid.runs.length)
            legend.push(
              this.entry(
                solid.runs,
                s('rect', {
                  x: 3,
                  y: 1,
                  width: 22,
                  height: 12,
                  class: `${look} mcf-face mcf-shade5`,
                }),
              ),
            );
        } else if ((source.type === 'curve' || source.type === 'trajectory') && solid.runs.length)
          legend.push(this.entry(solid.runs, s('path', { d: 'M2 7L26 7', class: line })));
        else if (anchor && (solid.runs.length || source.detail))
          requests.push({
            runs: solid.runs,
            key: solid.key,
            strong: source.emphasis === 'strong',
            at: anchor,
            gap: solid.text ? 0 : 11,
            opens: !!source.detail,
          });
        if (source.detail)
          texts.push(
            s(
              'g',
              {
                key: solid.key,
                class: 'mcf-active',
                'data-key': solid.key,
                tabindex: 0,
                role: 'button',
                'aria-expanded': String(this.context.open(this) === solid.key),
                'aria-label': fill(this.context.labels.details, {
                  name: name || plainStart(source.detail),
                }),
              },
              anchor
                ? s('circle', {
                    cx: round(anchor[0]),
                    cy: round(anchor[1]),
                    r: 14,
                    class: 'mcf-hit mcf-hit-inside',
                  })
                : null,
            ),
          );
      }
    });
    for (const { runs, key, strong, at, gap, opens } of requests) {
      const text = measure.runs(runs, strong);
      const sign = opens ? size * 1.4 : 0;
      const w = text + sign;
      const tall = size * 1.25;
      const places: [number, number][] = gap
        ? around(at[0], at[1], w, tall, gap)
        : [[at[0] - w / 2, at[1] - tall / 2]];
      const free = placer.place(key, w, tall, places)!;
      texts.push(
        s(
          'text',
          {
            x: round(free.x),
            y: round(free.y + tall * 0.78),
            class: `mcf-label${strong ? ' mcf-label-strong' : ''}`,
            ...(opens && { 'data-for': key }),
          },
          ...spans(runs, size),
        ),
      );
      if (opens) texts.push(signOf(free.x + w - size * 0.56, free.y + tall / 2, size, key));
    }
    parts.sort((p, q) => p.depth - q.depth);
    this.svg.setAttribute('viewBox', `0 0 ${round(width)} ${round(height)}`);
    this.svg.setAttribute('width', String(round(width)));
    this.svg.setAttribute('height', String(round(height)));
    const clip = `${prefix}-scene`;
    this.surface.draw([
      s('g', { 'aria-hidden': 'true', class: clip }, ...frame.back),
      s('g', {}, ...parts.map(({ draw }) => draw)),
      s('g', { class: 'mcf-names' }, ...frame.names),
      s('g', { class: 'mcf-labels' }, ...texts),
    ]);
    this.legend.element.toggleAttribute('hidden', !legend.length);
    this.legend.draw(legend);
  }
  private entry(runs: Run[], swatch: V): V {
    return h(
      'li',
      {},
      s(
        'svg',
        { class: 'mcf-swatch', viewBox: '0 0 28 14', width: 28, height: 14, 'aria-hidden': 'true' },
        swatch,
      ),
      h(
        'span',
        {},
        ...runs.map(({ text, script }) =>
          script === 'base' ? h('span', {}, text) : h(script, {}, text),
        ),
      ),
    );
  }

  /** The far sides of the box with a grid, and the names and numbers of the axes. */
  private frame(project: (p: P3) => P3, size: number, _parts: Part[], width: number) {
    const { measure } = this.context;
    const [X, Y, Z] = this.axes();
    const back: V[] = [];
    const names: V[] = [];
    const line = (p: P3, q: P3, kind: string) => {
      const [a, b] = [project(p), project(q)];
      back.push(
        s('line', {
          x1: round(a[0]),
          y1: round(a[1]),
          x2: round(b[0]),
          y2: round(b[1]),
          class: kind,
        }),
      );
    };
    const ends = ({ minimum, maximum }: AxisSource) => [minimum, maximum] as const;
    /** The end of an axis that lies farther from the viewer. */
    const far = (axis: AxisSource, at: (value: number) => P3) => {
      const [low, high] = ends(axis);
      return project(at(low))[2] <= project(at(high))[2] ? low : high;
    };
    const farX = far(X, (v) => [v, Y.minimum, Z.minimum]);
    const farY = far(Y, (v) => [X.minimum, v, Z.minimum]);
    const farZ = far(Z, (v) => [X.minimum, Y.minimum, v]);
    const nearX = X.minimum + X.maximum - farX;
    const nearY = Y.minimum + Y.maximum - farY;
    const ticks = (axis: AxisSource, count: number) => {
      const step = niceStep(axis.maximum - axis.minimum, count);
      const decimals = decimalsOf(step);
      return multiples(axis.minimum, axis.maximum, step).map((value) => ({
        value,
        text:
          Math.abs(axis.maximum) >= 1e5 || step < 1e-4
            ? formatNumber(value)
            : formatFixed(value, decimals),
      }));
    };
    const [tx, ty, tz] = [ticks(X, 4), ticks(Y, 4), ticks(Z, 4)];
    for (const { value } of tx) {
      line([value, Y.minimum, farZ], [value, Y.maximum, farZ], 'mcf-grid');
      line([value, farY, Z.minimum], [value, farY, Z.maximum], 'mcf-grid');
    }
    for (const { value } of ty) {
      line([X.minimum, value, farZ], [X.maximum, value, farZ], 'mcf-grid');
      line([farX, value, Z.minimum], [farX, value, Z.maximum], 'mcf-grid');
    }
    for (const { value } of tz) {
      line([X.minimum, farY, value], [X.maximum, farY, value], 'mcf-grid');
      line([farX, Y.minimum, value], [farX, Y.maximum, value], 'mcf-grid');
    }
    const centre = project([(X.minimum + X.maximum) / 2, (Y.minimum + Y.maximum) / 2, farZ]);
    // Numbers of two axes can meet at a corner; the first one stays.
    const written: { x: number; y: number; w: number }[] = [];
    const write = (
      axis: AxisSource,
      list: { value: number; text: string }[],
      at: (value: number) => P3,
      name: string,
      inward: P3,
    ) => {
      const [low, high] = ends(axis);
      line(at(low), at(high), 'mcf-axis');
      const p = project(at(low));
      const q = project(at(high));
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      // An axis that points at the viewer has no room for numbers.
      if (length < size * 2) return;
      let nx = -(q[1] - p[1]) / length;
      let ny = (q[0] - p[0]) / length;
      const mx = (p[0] + q[0]) / 2;
      const my = (p[1] + q[1]) / 2;
      if ((mx - inward[0]) * nx + (my - inward[1]) * ny < 0) [nx, ny] = [-nx, -ny];
      let widest = 0;
      let used = -Infinity;
      for (const { value, text } of list) {
        const t = project(at(value));
        const w = measure.text(text, 0.92);
        const along = Math.hypot(t[0] - p[0], t[1] - p[1]);
        const need = Math.abs(nx) * size * 1.3 + Math.abs(ny) * (w + size * 0.6);
        if (along - used < need) continue;
        const reach = 6 + (Math.abs(nx) * w + Math.abs(ny) * size) / 2;
        const spot = { x: t[0] + nx * reach, y: t[1] + ny * reach, w };
        const meets = (other: typeof spot) =>
          Math.abs(other.x - spot.x) < (other.w + w) / 2 + 4 && Math.abs(other.y - spot.y) < size;
        if (written.some(meets)) continue;
        written.push(spot);
        used = along;
        widest = Math.max(widest, w);
        back.push(
          s(
            'text',
            {
              x: round(spot.x),
              y: round(spot.y + size * 0.32),
              class: 'mcf-tick',
              'text-anchor': 'middle',
            },
            text,
          ),
        );
      }
      const runs = parseLabel(axis.label ?? name);
      if (axis.unit) runs.push({ text: ` (${axis.unit})`, script: 'base' });
      const w = measure.runs(runs);
      const reach = 14 + Math.abs(nx) * (widest + w / 2) + Math.abs(ny) * size * 1.6;
      const x = Math.max(2, Math.min(width - w - 2, mx + nx * reach - w / 2));
      const y = my + ny * reach + size * 0.32;
      names.push(
        s('text', { x: round(x), y: round(y), class: 'mcf-axis-name' }, ...spans(runs, size)),
      );
      this.placer.take({ x, y: y - size, w, h: size * 1.3 });
    };
    write(X, tx, (v) => [v, nearY, farZ], 'x', centre);
    write(Y, ty, (v) => [nearX, v, farZ], 'y', centre);
    // The vertical axis stands at the corner that is seen farthest to the left.
    const corners: [number, number][] = [
      [nearX, farY],
      [farX, nearY],
    ];
    const [cx, cy] = corners.sort(
      (p, q) => project([p[0], p[1], farZ])[0] - project([q[0], q[1], farZ])[0],
    )[0]!;
    write(Z, tz, (v) => [cx, cy, v], 'z', centre);
    return { back, names };
  }

  private listen() {
    const { svg, context } = this;
    let from: { x: number; y: number; moved: boolean } | null = null;
    svg.addEventListener('pointerdown', (event) => {
      if (event.button || (event.target as Element).closest('[data-for]')) return;
      from = { x: event.clientX, y: event.clientY, moved: false };
    });
    svg.addEventListener('pointermove', (event) => {
      if (!from) return;
      const dx = event.clientX - from.x;
      const dy = event.clientY - from.y;
      if (!from.moved && Math.hypot(dx, dy) < 4) return;
      if (!from.moved) svg.setPointerCapture(event.pointerId);
      from = { x: event.clientX, y: event.clientY, moved: true };
      this.turn(-dx * 0.6, dy * 0.5);
    });
    let dragged = false;
    const end = () => {
      dragged = from?.moved ?? false;
      from = null;
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('keydown', (event) => {
      if (event.target !== svg) return;
      const step = {
        ArrowLeft: [-10, 0],
        ArrowRight: [10, 0],
        ArrowUp: [0, 10],
        ArrowDown: [0, -10],
      }[event.key] as [number, number] | undefined;
      if (!step) return;
      event.preventDefault();
      this.turn(...step);
    });
    const open = (event: Event) => {
      const target = event.target as Element;
      const key =
        target.closest('[data-key]')?.getAttribute('data-key') ??
        target.closest('[data-for]')?.getAttribute('data-for');
      if (!key) return false;
      const mark = this.compiled.marks[Number(/^m(\d+)/.exec(key)![1])]!.source;
      const name = mark.label ?? mark.text;
      context.toggle(this, key, name ? labelText(name) : plainStart(mark.detail!), mark.detail!);
      return true;
    };
    svg.addEventListener('click', (event) => {
      if (!dragged) open(event);
      dragged = false;
    });
    svg.addEventListener('keydown', (event) => {
      if (event.target !== svg && (event.key === 'Enter' || event.key === ' ') && open(event))
        event.preventDefault();
    });
  }

  data(): DataTable[] {
    const { program, labels } = this.context;
    const show = (value: number) =>
      Number.isFinite(value) ? formatNumber(value) : labels.undefined;
    const heads = this.axes().map((axis, k) => ({
      text: axis.label ? labelText(axis.label) : 'xyz'[k]!,
      ...(axis.unit && { unit: axis.unit }),
    }));
    const tables: DataTable[] = [];
    const points: string[][] = [];
    let count = 0;
    this.compiled.marks.forEach((mark) => {
      const { source, fields } = mark;
      const name = source.label ? labelText(source.label) : fill(labels.curve, { number: ++count });
      program.copies(mark, () => {
        if (source.type === 'surface') {
          const at = ({ minimum, maximum }: AxisSource) =>
            Array.from({ length: 5 }, (_, n) => minimum + ((maximum - minimum) * n) / 4);
          const f = fields['expression'] as () => number;
          const { slots } = program.machine;
          tables.push({
            caption: name,
            head: [
              { text: `${heads[1]!.text} \\ ${heads[0]!.text}` },
              ...at(this.source.x).map((x) => ({ text: show(x) })),
            ],
            rows: at(this.source.y).map((y) => [
              show(y),
              ...at(this.source.x).map((x) => {
                slots[mark.slots[0]!] = x;
                slots[mark.slots[1]!] = y;
                return show(f());
              }),
            ]),
          });
        } else if (source.type === 'point')
          points.push([
            name,
            ...['x', 'y', 'z'].map((axis) => show((fields[axis] as () => number)())),
          ]);
        else if (source.type === 'trajectory') {
          const rows = stops(program.cursor + 1).map((n) => {
            program.seek(n);
            return ['x', 'y', 'z'].map((axis) => show((fields[axis] as () => number)()));
          });
          program.seek(program.cursor);
          tables.push({ caption: name, head: heads, rows });
        }
      });
    });
    if (points.length)
      tables.push({
        caption: labels.points,
        head: [{ text: labels.label }, ...heads],
        rows: points,
      });
    return tables;
  }
}
