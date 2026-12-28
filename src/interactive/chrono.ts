/** The `timeline` view (Section 29.4): a list of events beside an axis drawn to scale. */
import { decimalsOf, formatFixed, multiples, niceStep } from './format.js';
import { parseLabel } from './label.js';
import type { CompiledView } from './model.js';
import { round } from './place.js';
import type { TimelineSource } from './types.js';
import { el, s, Surface, type V } from './vdom.js';
import type { View, ViewContext } from './view.js';

export class TimelineView implements View {
  readonly element: HTMLElement;
  private readonly source: TimelineSource;
  private readonly list_: HTMLOListElement;
  private readonly svg: SVGSVGElement;
  private readonly surface: Surface;

  constructor(
    private readonly context: ViewContext,
    readonly compiled: CompiledView,
    index: number,
  ) {
    const { document, prefix } = context;
    this.source = compiled.source as TimelineSource;
    this.element = el(document, 'div', { class: 'mcf-drawing mcf-timeline' });
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'mcf-svg');
    this.svg.setAttribute('aria-hidden', 'true');
    this.surface = new Surface(this.svg);
    this.list_ = el(document, 'ol', { class: 'mcf-events' });
    this.source.events.forEach((event, k) => {
      const title = el(document, 'span', { class: 'mcf-event-title' });
      for (const { text, script } of parseLabel(event.title))
        title.append(script === 'base' ? text : el(document, script, {}, text));
      const name = [el(document, 'span', { class: 'mcf-event-date' }, event.date), title];
      const item = el(document, 'li', { class: `mcf-event mcf-s${event.series ?? 1}` });
      if (event.detail) {
        const id = `${prefix}-event${index}-${k}`;
        const button = el(
          document,
          'button',
          {
            type: 'button',
            class: 'mcf-event-button',
            'aria-expanded': 'false',
            'aria-controls': id,
          },
          ...name,
        );
        const detail = el(document, 'div', { id, class: 'mcf-event-detail', hidden: true });
        context.rich(detail, event.detail, false);
        const show = (on: boolean) => {
          button.setAttribute('aria-expanded', String(on));
          detail.toggleAttribute('hidden', !on);
          context.redraw();
        };
        button.addEventListener('click', () => show(detail.hasAttribute('hidden')));
        item.addEventListener('keydown', (e) => {
          if (e.key !== 'Escape' || detail.hasAttribute('hidden')) return;
          show(false);
          button.focus();
        });
        item.append(button, detail);
      } else item.append(el(document, 'div', { class: 'mcf-event-plain' }, ...name));
      this.list_.append(item);
    });
    this.element.append(this.svg, this.list_);
  }

  draw(): void {
    const { measure } = this.context;
    const size = measure.size;
    const { events, unit } = this.source;
    const items = [...this.list_.children] as HTMLElement[];
    const height = this.list_.offsetHeight;
    const ends = events.flatMap(({ at, range }) => (range ? [range.from, range.to] : [at!]));
    let low = Math.min(...ends);
    let high = Math.max(...ends);
    if (low === high) [low, high] = [low - 1, high + 1];
    const step = niceStep(high - low, Math.max(2, height / (size * 5)));
    const decimals = decimalsOf(step);
    const ticks = multiples(Math.floor(low / step) * step, Math.ceil(high / step) * step, step);
    low = Math.min(low, ticks[0] ?? low);
    high = Math.max(high, ticks.at(-1) ?? high);
    const text = (value: number) => formatFixed(value, decimals);
    const top = size * (unit ? 2.2 : 0.9);
    const bottom = Math.max(top + 40, height - size * 0.9);
    const y = (value: number) => top + ((value - low) / (high - low)) * (bottom - top);
    const wide = Math.max(...ticks.map((value) => measure.text(text(value), 0.92)));
    const axis = wide + 14;
    // Spans that overlap in time stand side by side.
    const lanes: number[] = [];
    const laneOf = events.map(({ range }) => {
      if (!range) return 0;
      let lane = lanes.findIndex((until) => until <= range.from);
      if (lane < 0) lane = lanes.push(0) - 1;
      lanes[lane] = range.to;
      return lane;
    });
    const reach = axis + 6 + lanes.length * 10;
    const width = reach + 34;
    const shapes: V[] = [
      s('line', {
        x1: round(axis),
        y1: round(top),
        x2: round(axis),
        y2: round(bottom),
        class: 'mcf-axis',
      }),
      ...ticks.flatMap((value) => [
        s('line', {
          x1: round(axis - 5),
          y1: round(y(value)),
          x2: round(axis),
          y2: round(y(value)),
          class: 'mcf-axis',
        }),
        s(
          'text',
          {
            x: round(axis - 9),
            y: round(y(value) + size * 0.32),
            class: 'mcf-tick',
            'text-anchor': 'end',
          },
          text(value),
        ),
      ]),
    ];
    if (unit) shapes.push(s('text', { x: 0, y: round(size), class: 'mcf-axis-name' }, unit));
    events.forEach((event, k) => {
      const look = `mcf-s${event.series ?? 1}`;
      const item = items[k]!;
      const row = item.offsetTop + size * 1.05;
      let from: [number, number];
      if (event.range) {
        const x = axis + 8 + laneOf[k]! * 10;
        const [y0, y1] = [y(event.range.from), y(event.range.to)];
        shapes.push(
          s('rect', {
            x: round(x),
            y: round(y0),
            width: 6,
            height: round(Math.max(3, y1 - y0)),
            rx: 3,
            class: `${look} mcf-span`,
          }),
        );
        from = [x + 6, Math.max(y0, Math.min(y1, row))];
      } else {
        const at = y(event.at!);
        shapes.push(
          s('circle', { cx: round(axis), cy: round(at), r: 5, class: `${look} mcf-dot` }),
        );
        from = [axis + 5, at];
      }
      const bend = reach + 6;
      shapes.unshift(
        s('path', {
          d: `M${round(from[0])} ${round(from[1])}${from[0] < reach ? `H${round(reach)}` : ''}C${round(bend + 10)} ${round(from[1])} ${round(bend + 4)} ${round(row)} ${round(width - 4)} ${round(row)}`,
          class: `${look} mcf-leader`,
        }),
      );
    });
    this.svg.setAttribute('viewBox', `0 0 ${round(width)} ${round(height)}`);
    this.svg.setAttribute('width', String(round(width)));
    this.svg.setAttribute('height', String(round(height)));
    this.surface.draw(shapes);
  }
}
