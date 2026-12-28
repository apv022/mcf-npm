/** The `table` view (Section 29.6). */
import { formatNumber } from './format.js';
import type { CompiledView } from './model.js';
import type { TableSource } from './types.js';
import { el, h, Surface } from './vdom.js';
import type { View, ViewContext } from './view.js';

export class TableView implements View {
  readonly element: HTMLElement;
  private readonly body: Surface;

  constructor(
    private readonly context: ViewContext,
    readonly compiled: CompiledView,
  ) {
    const { document } = context;
    const source = compiled.source as TableSource;
    const row = el(document, 'tr');
    for (const { label, unit } of source.columns) {
      const cell = el(document, 'th', { scope: 'col' });
      const name = el(document, 'span');
      context.rich(name, label, true);
      cell.append(name, ...(unit ? [` (${unit})`] : []));
      row.append(cell);
    }
    const body = el(document, 'tbody');
    this.body = new Surface(body);
    this.element = el(
      document,
      'div',
      { class: 'mcf-table-wrap', tabindex: 0, role: 'group' },
      el(document, 'table', { class: 'mcf-table' }, el(document, 'thead', {}, row), body),
    );
  }

  draw(): void {
    const { program, labels } = this.context;
    const { columns, repeat } = this.compiled;
    const rows: ReturnType<typeof h>[] = [];
    program.repeat(repeat!, () => {
      rows.push(
        h(
          'tr',
          {},
          ...columns.map((read) => {
            const value = read();
            return Number.isFinite(value)
              ? h('td', {}, formatNumber(value))
              : h('td', { class: 'mcf-undefined' }, labels.undefined);
          }),
        ),
      );
    });
    this.body.draw(rows);
  }
}
