/** Controls for parameters (Section 34, item 1): native inputs, one row for each parameter. */
import type { RichRenderer } from './figure.js';
import { decimalsOf, formatFixed, formatNumber, plainNumber } from './format.js';
import { fill, type Labels } from './labels.js';
import { nearestSettable, stepOf, stepValue } from './model.js';
import type { ParameterSource } from './types.js';
import { el } from './vdom.js';

/** Settable values by their position, for a native range input with whole steps. */
class Positions {
  private readonly grid: number;
  /** Position of an authored value that lies between the steps, or -1. */
  private readonly extra: number = -1;
  readonly last: number;
  constructor(private readonly parameter: ParameterSource) {
    const { minimum, maximum, value } = parameter as {
      minimum: number;
      maximum: number;
      value: number;
    };
    const step = stepOf(parameter);
    const slack = 1e-9 * (maximum - minimum);
    // Multiples of the step strictly below the maximum.
    this.grid = Math.max(1, Math.ceil((maximum - slack - minimum) / step));
    const k = (value - minimum) / step;
    const onGrid =
      Math.abs(Math.round(k) * step + minimum - value) <= slack && Math.round(k) < this.grid;
    if (!onGrid && maximum - value > slack) this.extra = Math.floor(k) + 1;
    this.last = this.grid + (this.extra < 0 ? 0 : 1);
  }
  at(position: number): number {
    const { minimum, maximum, value } = this.parameter as {
      minimum: number;
      maximum: number;
      value: number;
    };
    if (position >= this.last) return maximum;
    if (position === this.extra) return value;
    const k = this.extra >= 0 && position > this.extra ? position - 1 : position;
    return minimum + k * stepOf(this.parameter);
  }
  of(value: number): number {
    const { minimum, maximum } = this.parameter as { minimum: number; maximum: number };
    if (value >= maximum) return this.last;
    if (this.extra >= 0 && value === this.parameter.value) return this.extra;
    const k = Math.min(this.grid, Math.round((value - minimum) / stepOf(this.parameter)));
    return this.extra >= 0 && k >= this.extra ? k + 1 : k;
  }
}

/** Marks how much of a range input is filled, for the track. */
export const fillTrack = (input: HTMLInputElement) => {
  const share =
    (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min) || 1);
  input.style.setProperty('--mcf-share', `${(share * 100).toFixed(2)}%`);
};

export class ParameterControl {
  readonly element: HTMLElement;
  readonly name: string;
  private value: number | boolean;
  private readonly update: (value: number | boolean) => void;
  private readonly decimals: number;

  constructor(
    private readonly document: Document,
    readonly parameter: ParameterSource,
    private readonly labels: Labels,
    prefix: string,
    private readonly rich: RichRenderer,
    private readonly change: (value: number | boolean) => void,
  ) {
    this.value = parameter.value;
    const id = `${prefix}-p-${parameter.id}`;
    const label = el(document, 'span', { class: 'mcf-name', id });
    rich(label, parameter.label, true);
    this.name = readable(label);
    this.decimals =
      parameter.type === undefined || parameter.type === 'number'
        ? decimalsOf(
            parameter.minimum!,
            parameter.maximum!,
            stepOf(parameter),
            Number(parameter.value),
          )
        : 0;
    if (parameter.type === 'boolean') {
      this.element = el(document, 'label', { class: 'mcf-control mcf-switch' });
      const input = el(document, 'input', { type: 'checkbox', role: 'switch' });
      input.addEventListener('change', () => change(input.checked));
      this.element.append(input, el(document, 'span', { class: 'mcf-switch-track' }), label);
      this.update = (value) => (input.checked = value === true);
    } else if (parameter.type === 'choice') {
      [this.element, this.update] = this.choice(label, id);
    } else [this.element, this.update] = this.range(label, id);
    this.update(this.value);
  }

  /** The value with its unit, for announcements. */
  get spoken(): string {
    const { type, choices, unit } = this.parameter;
    if (type === 'boolean') return this.value ? this.labels.on : this.labels.off;
    if (type === 'choice') {
      const made = this.document.createElement('span');
      this.rich(made, choices!.find(({ value }) => value === this.value)?.label ?? '', true);
      return readable(made);
    }
    return this.text(Number(this.value)) + (unit ? ` ${unit}` : '');
  }
  private text(value: number): string {
    return this.decimals < 7 && Math.abs(value) < 1e7
      ? formatFixed(value, this.decimals)
      : formatNumber(value, 6);
  }
  show(value: number | boolean): void {
    if (value === this.value) return;
    this.value = value;
    this.update(value);
  }

  private choice(label: HTMLElement, id: string): [HTMLElement, (value: number | boolean) => void] {
    const { document, parameter } = this;
    const choices = parameter.choices!;
    const unit = parameter.unit
      ? [el(document, 'span', { class: 'mcf-unit' }, parameter.unit)]
      : [];
    if (choices.length > 6) {
      const select = el(document, 'select', { 'aria-labelledby': id });
      for (const { label: text } of choices) {
        const made = document.createElement('span');
        this.rich(made, text, true);
        select.append(el(document, 'option', {}, readable(made)));
      }
      select.addEventListener('change', () => this.change(choices[select.selectedIndex]!.value));
      return [
        el(
          document,
          'div',
          { class: 'mcf-control' },
          label,
          el(document, 'div', { class: 'mcf-row' }, select, ...unit),
        ),
        (value) => (select.selectedIndex = choices.findIndex((choice) => choice.value === value)),
      ];
    }
    const inputs: HTMLInputElement[] = [];
    const options = choices.map(({ value, label: text }) => {
      const input = el(document, 'input', { type: 'radio', name: id });
      input.addEventListener('change', () => input.checked && this.change(value));
      inputs.push(input);
      const made = el(document, 'span');
      this.rich(made, text, true);
      return el(document, 'label', { class: 'mcf-choice' }, input, made);
    });
    return [
      el(
        document,
        'div',
        { class: 'mcf-control', role: 'radiogroup', 'aria-labelledby': id },
        el(document, 'div', { class: 'mcf-row' }, label, ...unit),
        el(document, 'div', { class: 'mcf-choices' }, ...options),
      ),
      (value) => inputs.forEach((input, k) => (input.checked = choices[k]!.value === value)),
    ];
  }

  private range(label: HTMLElement, id: string): [HTMLElement, (value: number | boolean) => void] {
    const { document, parameter, labels, name } = this;
    const positions = new Positions(parameter);
    const range = el(document, 'input', {
      type: 'range',
      min: 0,
      max: positions.last,
      step: 1,
      'aria-labelledby': id,
    });
    range.addEventListener('input', () => this.change(positions.at(Number(range.value))));
    const field = el(document, 'input', {
      type: 'number',
      step: 'any',
      min: parameter.minimum,
      max: parameter.maximum,
      inputmode: 'decimal',
      'aria-label': fill(labels.valueOf, { name }),
    });
    const commit = () => {
      const typed = field.value.trim() === '' ? NaN : Number(field.value);
      if (Number.isFinite(typed)) this.change(nearestSettable(parameter, typed));
      // Shows the settable value that was taken, or the old one again.
      field.value = plainNumber(Number(this.value));
    };
    const step = (sign: 1 | -1) => this.change(stepValue(parameter, Number(this.value), sign));
    field.addEventListener('change', commit);
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') commit();
      else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        step(event.key === 'ArrowUp' ? 1 : -1);
      }
    });
    const button = (text: string, sign: 1 | -1, title: string) => {
      const made = el(
        document,
        'button',
        { type: 'button', class: 'mcf-button mcf-icon', 'aria-label': fill(title, { name }) },
        text,
      );
      made.addEventListener('click', () => step(sign));
      return made;
    };
    const [less, more] = [button('−', -1, labels.decrease), button('+', 1, labels.increase)];
    const digits = Math.max(
      ...[parameter.minimum!, parameter.maximum!].map(
        (value) => formatFixed(value, Math.min(this.decimals, 6)).length,
      ),
    );
    field.style.setProperty('--mcf-digits', String(Math.min(10, digits)));
    const unit = parameter.unit
      ? [el(document, 'span', { class: 'mcf-unit' }, parameter.unit)]
      : [];
    return [
      el(
        document,
        'div',
        { class: 'mcf-control' },
        el(
          document,
          'div',
          { class: 'mcf-row' },
          label,
          el(document, 'span', { class: 'mcf-value' }, field, ...unit),
        ),
        el(document, 'div', { class: 'mcf-row mcf-slide' }, less, range, more),
      ),
      (value) => {
        const number = Number(value);
        range.value = String(positions.of(number));
        range.setAttribute(
          'aria-valuetext',
          this.text(number) + (parameter.unit ? ` ${parameter.unit}` : ''),
        );
        fillTrack(range);
        // A clean decimal, not the rounding error of a sum of steps.
        field.value = plainNumber(number);
        disable(less, number <= parameter.minimum!);
        disable(more, number >= parameter.maximum!);
      },
    ];
  }
}

/** Unlike `disabled`, this keeps the keyboard focus on the button. */
export const disable = (button: HTMLButtonElement, on: boolean) =>
  button.setAttribute('aria-disabled', String(on));

/** The text of a rendered label; TeX renderers often keep a copy for screen readers. */
export function readable(element: HTMLElement): string {
  const copy = element.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"], annotation').forEach((node) => node.remove());
  return (copy.textContent || element.textContent || '').replace(/\s+/g, ' ').trim();
}
