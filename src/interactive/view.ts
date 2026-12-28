import type { Labels } from './labels.js';
import type { CompiledView, FigureProgram } from './model.js';
import type { Measure } from './place.js';
import type { ParameterValues } from './types.js';

/** What a view may use of the figure that it belongs to. */
export interface ViewContext {
  document: Document;
  program: FigureProgram;
  labels: Labels;
  /** Prefix that makes element IDs unique in the page. */
  prefix: string;
  measure: Measure;
  /** Writes rich content into an element. */
  rich(target: HTMLElement, source: string, inline: boolean): void;
  /** Address of a packaged file, or null while it is unknown. */
  asset(reference: string): string | null;
  /** A change made by hand inside the view. */
  change(values: ParameterValues): void;
  /** Shows or hides the explanation of the element with this `data-key`. */
  toggle(view: View, key: string, name: string, source: string): void;
  /** The `data-key` whose explanation is open in this view. */
  open(view: View): string | null;
  /** Asks for a redraw of everything. */
  redraw(): void;
  /** Tells that a camera was turned, for the reset button. */
  moved(): void;
  announce(text: string): void;
}

/** Values for the data alternative. Cells are text; `rich` heads are Markdown. */
export interface DataTable {
  caption: string;
  head: { text: string; rich?: boolean; unit?: string }[];
  rows: string[][];
}

export interface View {
  readonly element: HTMLElement;
  readonly compiled: CompiledView;
  /** Draws the current state of the program into the available width. */
  draw(width: number): void;
  /** Undoes a turn of the camera. */
  reset?(): void;
  data?(): DataTable[];
  /** An equivalent list, for views that are graphs. */
  list?(): HTMLElement;
}

/** The first sentence of rich content as plain text, for names of parts without a label. */
export function plainStart(rich: string, length = 60): string {
  const text = rich
    .replace(/\$([^$]*)\$/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const sentence = /^.*?[.:!?](?=\s|$)/.exec(text)?.[0].slice(0, -1) ?? text;
  return sentence.length <= length ? sentence : `${sentence.slice(0, length - 1).trimEnd()}…`;
}
