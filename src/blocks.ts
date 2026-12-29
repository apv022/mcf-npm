/**
 * The part of CommonMark's block structure that decides which lines belong to fenced
 * code: fences, list items, block quotes, HTML blocks, and paragraph continuation.
 */
export interface Fence {
  marker: '`' | '~';
  length: number;
  info: string;
}

const HTML_BLOCKS: Array<[start: RegExp, end: RegExp | 'blank']> = [
  [/^<(?:script|pre|style|textarea)(?:\s|>|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<![A-Za-z]/, />/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [
    /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$)/i,
    'blank',
  ],
];
const HTML_TAG =
  /^(?:<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[A-Za-z][A-Za-z0-9-]*\s*>)\s*$/;

/** Width of the leading white space, with tab stops of four columns from `column`. */
function indentation(line: string, column = 0): { width: number; length: number } {
  let width = 0;
  let length = 0;
  for (; line[length] === ' ' || line[length] === '\t'; length++)
    width += line[length] === ' ' ? 1 : 4 - ((column + width) % 4);
  return { width, length };
}
/** Remove `columns` columns of leading white space; a tab may be split. */
function outdent(line: string, columns: number, column = 0): string {
  const { width, length } = indentation(line, column);
  return ' '.repeat(Math.max(0, width - columns)) + line.slice(length);
}

export function openingFence(line: string): Fence | undefined {
  const match = /^ {0,3}(?:(`{3,})([^`]*)|(~{3,})(.*))$/.exec(line);
  if (!match) return;
  const run = match[1] ?? match[3];
  return {
    marker: run[0] as Fence['marker'],
    length: run.length,
    info: (match[2] ?? match[4]).trim(),
  };
}
export function closesFence(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return !!match && match[1][0] === fence.marker && match[1].length >= fence.length;
}

export type LineKind =
  /** A fence opens here, on a line of the scanned text itself. */
  { kind: 'open'; fence: Fence } | { kind: 'code' } | { kind: 'close' } | { kind: 'other' };

export class BlockScanner {
  /** The open fence of this level, not one inside a list item or a block quote. */
  fence?: Fence;
  /** The fence that the last line opened, at this level or inside a container. */
  opened?: Fence;
  private htmlEnd?: RegExp | 'blank';
  private paragraph = false;
  private container?: { quote: boolean; indent: number; blocks: BlockScanner; empty: boolean };

  push(line: string): LineKind {
    this.opened = undefined;
    if (this.fence) {
      if (!closesFence(line, this.fence)) return { kind: 'code' };
      this.fence = undefined;
      return { kind: 'close' };
    }
    if (this.htmlEnd) {
      if (this.htmlEnd === 'blank' ? !line.trim() : this.htmlEnd.test(line))
        this.htmlEnd = undefined;
      return { kind: 'other' };
    }
    const { width, length } = indentation(line);
    const text = line.slice(length);
    if (this.container && this.continues(line, width, text)) return { kind: 'other' };
    this.container = undefined;
    if (!text.trim()) {
      this.paragraph = false;
      return { kind: 'other' };
    }
    if (width > 3) return { kind: 'other' }; // indented code, or more of a paragraph
    const fence = openingFence(line);
    if (fence) {
      this.paragraph = false;
      this.fence = this.opened = fence;
      return { kind: 'open', fence };
    }
    if (text[0] === '>') {
      this.paragraph = false;
      this.container = { quote: true, indent: 0, blocks: new BlockScanner(), empty: false };
      this.inside(quoteContent(text, width));
      return { kind: 'other' };
    }
    if (/^(?:#{1,6}(?:[ \t]|$)|(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$)/.test(text)) {
      this.paragraph = false;
      return { kind: 'other' };
    }
    if (this.paragraph && /^(?:=+|-+)[ \t]*$/.test(text)) {
      this.paragraph = false;
      return { kind: 'other' };
    }
    if (this.listItem(text, width)) return { kind: 'other' };
    const html =
      HTML_BLOCKS.find(([start]) => start.test(text)) ??
      (!this.paragraph && HTML_TAG.test(text) ? ([HTML_TAG, 'blank'] as const) : undefined);
    if (html) {
      this.paragraph = false;
      if (html[1] === 'blank' || !html[1].test(text)) this.htmlEnd = html[1];
      return { kind: 'other' };
    }
    this.paragraph = true;
    return { kind: 'other' };
  }

  private continues(line: string, width: number, text: string): boolean {
    const container = this.container!;
    if (container.quote) {
      if (width <= 3 && text[0] === '>') {
        this.inside(quoteContent(text, width));
        return true;
      }
    } else if (!text) {
      // A list item cannot begin with two blank lines.
      if (container.empty) return false;
      this.inside('');
      return true;
    } else if (width >= container.indent) {
      container.empty = false;
      this.inside(outdent(line, container.indent));
      return true;
    }
    return !!text && container.blocks.inParagraph() && !startsBlock(line, text, width);
  }

  private inside(line: string): void {
    const { blocks } = this.container!;
    blocks.push(line);
    this.opened = blocks.opened;
  }

  private inParagraph(): boolean {
    if (this.container) return this.container.blocks.inParagraph();
    return this.paragraph && !this.fence && !this.htmlEnd;
  }

  private listItem(text: string, width: number): boolean {
    const match = /^([-+*]|(\d{1,9})[.)])(?=[ \t]|$)/.exec(text);
    if (!match) return false;
    const rest = text.slice(match[0].length);
    if (this.paragraph && (!rest.trim() || (match[2] && Number(match[2]) !== 1))) return false;
    const after = width + match[0].length;
    const space = indentation(rest, after).width;
    const padding = !rest.trim() || space > 4 ? 1 : space;
    this.paragraph = false;
    this.container = {
      quote: false,
      indent: after + padding,
      blocks: new BlockScanner(),
      empty: !rest.trim(),
    };
    this.inside(outdent(rest, padding, after));
    return true;
  }
}

/** The line starts a block, so it does not lazily continue a paragraph of a container. */
function startsBlock(line: string, text: string, width: number): boolean {
  if (width > 3) return false;
  return (
    !!openingFence(line) ||
    /^(?:>|(?:#{1,6}|[-+*]|\d{1,9}[.)])(?:[ \t]|$))/.test(text) ||
    /^(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$/.test(text) ||
    HTML_BLOCKS.some(([start]) => start.test(text))
  );
}
function quoteContent(text: string, width: number): string {
  const rest = text.slice(1);
  return /^[ \t]/.test(rest) ? outdent(rest, 1, width + 1) : rest;
}
