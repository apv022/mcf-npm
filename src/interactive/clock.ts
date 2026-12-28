/** Play, pause, steps, scrubber, and speed for a model (Section 34, item 3). */
import { disable, fillTrack, readable } from './controls.js';
import type { RichRenderer } from './figure.js';
import { decimalsOf, formatFixed } from './format.js';
import { fill, type Labels } from './labels.js';
import type { FigureProgram } from './model.js';
import { el } from './vdom.js';

const SPEEDS = [0.25, 0.5, 1, 2, 4];
const ICONS = {
  play: 'M5 3L13 8L5 13Z',
  pause: 'M4 3H7V13H4ZM9 3H12V13H9Z',
  back: 'M12 3L6 8L12 13ZM3.5 3H5.5V13H3.5Z',
  forward: 'M4 3L10 8L4 13ZM10.5 3H12.5V13H10.5Z',
};

export class ChronoControls {
  readonly element: HTMLElement;
  playing = false;
  private readonly play_: HTMLButtonElement;
  private readonly back: HTMLButtonElement;
  private readonly forward: HTMLButtonElement;
  private readonly range: HTMLInputElement;
  private readonly output: HTMLElement;
  private readonly note: HTMLElement;
  private readonly decimals: number;
  private speed = 1;
  private frame = 0;
  private timer = 0;

  constructor(
    private readonly document: Document,
    private readonly program: FigureProgram,
    private readonly labels: Labels,
    prefix: string,
    rich: RichRenderer,
    private readonly moved: () => void,
  ) {
    const { time } = program.figure.model!;
    this.decimals = Math.min(4, decimalsOf(time.step));
    const id = `${prefix}-time`;
    const name = el(document, 'span', { class: 'mcf-name', id });
    rich(name, time.label ?? labels.time, true);
    this.output = el(document, 'span', { class: 'mcf-number' });
    const button = (icon: keyof typeof ICONS, label: string, act: () => void) => {
      const made = el(document, 'button', {
        type: 'button',
        class: 'mcf-button mcf-icon',
        'aria-label': label,
        title: label,
      });
      setIcon(made, icon);
      made.addEventListener('click', act);
      return made;
    };
    this.play_ = button('play', labels.play, () => (this.playing ? this.pause() : this.play()));
    this.play_.classList.add('mcf-play');
    this.back = button('back', labels.stepBack, () => this.step(-1));
    this.forward = button('forward', labels.stepForward, () => this.step(1));
    this.range = el(document, 'input', { type: 'range', min: 0, step: 1, 'aria-labelledby': id });
    this.range.addEventListener('input', () => {
      this.pause();
      this.go(Number(this.range.value));
    });
    const speed = el(document, 'select', { 'aria-label': labels.speed });
    for (const value of SPEEDS)
      speed.append(el(document, 'option', { value, selected: value === 1 }, `${value}×`));
    speed.addEventListener('change', () => {
      this.speed = Number(speed.value);
      if (this.playing) {
        this.pause();
        this.play();
      }
    });
    this.note = el(document, 'p', { class: 'mcf-note', hidden: true });
    this.element = el(
      document,
      'div',
      { class: 'mcf-control mcf-clock', role: 'group', 'aria-label': labels.timeControls },
      el(
        document,
        'div',
        { class: 'mcf-row' },
        name,
        el(
          document,
          'span',
          { class: 'mcf-value' },
          this.output,
          ...(time.unit ? [el(document, 'span', { class: 'mcf-unit' }, time.unit)] : []),
        ),
      ),
      this.range,
      el(
        document,
        'div',
        { class: 'mcf-row mcf-transport' },
        this.back,
        this.play_,
        this.forward,
        speed,
      ),
      this.note,
    );
  }

  private get last(): number {
    return Math.max(0, this.program.run!.points - 1);
  }
  /** What one press of a step button moves: a hundredth of a long run, a grid step of a short one. */
  private get stride(): number {
    return this.last <= 200 ? 1 : Math.round(this.last / 100);
  }
  private go(point: number) {
    this.program.setCursor(Math.max(0, Math.min(this.last, Math.round(point))));
    this.moved();
  }
  private step(sign: number) {
    this.pause();
    this.go(this.program.cursor + sign * this.stride);
  }

  play(): void {
    if (this.last < 1) return;
    const view = this.document.defaultView!;
    this.playing = true;
    if (this.program.cursor >= this.last) this.go(0);
    this.show();
    const { time } = this.program.figure.model!;
    // Real time when the unit is the second and the run has a watchable length.
    const seconds = time.unit === 's' && time.end >= 2 && time.end <= 20 ? time.end : 8;
    const total = Math.round(time.end / time.step);
    if (view.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // No continuous motion: a few steps with a pause after each.
      const start = this.program.cursor;
      let n = 0;
      const next = () => {
        n++;
        this.go(start + ((this.last - start) * n) / 6);
        if (n >= 6 || this.program.cursor >= this.last) this.pause();
        else this.timer = view.setTimeout(next, 900 / this.speed);
      };
      this.timer = view.setTimeout(next, 500);
      return;
    }
    let position = this.program.cursor;
    let before: number | null = null;
    const tick = (now: number) => {
      if (!this.playing) return;
      // A hidden or slow page does not jump far ahead.
      const passed = before === null ? 0 : Math.min(100, now - before);
      before = now;
      position += (passed / 1000) * (total / seconds) * this.speed;
      const point = Math.min(this.last, Math.floor(position));
      if (point !== this.program.cursor) this.go(point);
      if (point >= this.last) this.pause();
      else this.frame = view.requestAnimationFrame(tick);
    };
    this.frame = view.requestAnimationFrame(tick);
  }
  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    const view = this.document.defaultView!;
    view.cancelAnimationFrame(this.frame);
    view.clearTimeout(this.timer);
    this.show();
  }

  get spoken(): string {
    const { time } = this.program.figure.model!;
    return fill(this.labels.equals, {
      name: readable(this.element.querySelector<HTMLElement>('.mcf-name')!),
      value: `${this.output.textContent}${time.unit ? ` ${time.unit}` : ''}`,
    });
  }

  show(): void {
    const { program, labels, range } = this;
    const { cursor } = program;
    const run = program.run!;
    const text = run.points ? formatFixed(cursor * run.step, this.decimals) : labels.undefined;
    if (this.output.textContent !== text) this.output.textContent = text;
    // The scale covers the whole time, so that a shorter run is seen to be shorter.
    range.max = String(this.last);
    range.value = String(Math.max(0, cursor));
    const { unit } = program.figure.model!.time;
    range.setAttribute('aria-valuetext', text + (unit ? ` ${unit}` : ''));
    range.disabled = this.last < 1;
    fillTrack(range);
    disable(this.back, cursor <= 0);
    disable(this.forward, cursor >= this.last);
    disable(this.play_, this.last < 1);
    const label = this.playing ? labels.pause : labels.play;
    if (this.play_.title !== label) {
      this.play_.title = label;
      this.play_.setAttribute('aria-label', label);
      setIcon(this.play_, this.playing ? 'pause' : 'play');
    }
    const ended =
      run.status === 'stopped'
        ? labels.runStopped
        : run.status === 'undefined'
          ? labels.runUndefined
          : '';
    this.note.hidden = !ended || cursor < this.last;
    if (this.note.textContent !== ended) this.note.textContent = ended;
  }
}

function setIcon(button: HTMLButtonElement, icon: keyof typeof ICONS) {
  const { ownerDocument: document } = button;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[icon]);
  svg.append(path);
  button.replaceChildren(svg);
}
