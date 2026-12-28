export type MathExpression = { source: string; displayMode: boolean };

function closingDelimiter(source: string, start: number, delimiter: string): number {
  for (let index = start; index <= source.length - delimiter.length; index++) {
    if (source.startsWith(delimiter, index)) {
      let backslashes = 0;
      for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor--) backslashes++;
      if (backslashes % 2 === 0) return index;
    }
  }
  return -1;
}

/** The `$` that closes the one at `start`, or -1 if that one is not an opening dollar sign. */
function closingDollar(source: string, start: number): number {
  if (!/\S/.test(source[start + 1] ?? ' ')) return -1;
  for (let end = start; (end = closingDelimiter(source, end + 1, '$')) >= 0;)
    if (/\S/.test(source[end - 1]) && !/[0-9]/.test(source[end + 1] ?? '')) return end;
  return -1;
}

function fenceAt(source: string, index: number): { end: number } | undefined {
  if (index > 0 && source[index - 1] !== '\n') return undefined;
  const line = source.slice(index).match(/^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/);
  if (!line) return undefined;
  const marker = line[1][0];
  const length = line[1].length;
  let cursor = index + line[0].length;
  const closing = new RegExp(`^ {0,3}${marker}{${length},}[ \\t]*(?:\\n|$)`);
  while (cursor <= source.length) {
    const end = source.indexOf('\n', cursor);
    const lineEnd = end < 0 ? source.length : end + 1;
    if (closing.test(source.slice(cursor, lineEnd))) return { end: lineEnd };
    if (end < 0) break;
    cursor = lineEnd;
  }
  return { end: source.length };
}

export interface ProtectedMath {
  source: string;
  expressions: MathExpression[];
  /** The original text of the math spans in `text`. */
  unprotect(text: string): string;
  /** `text` with every math span replaced by what `render` returns for it. */
  replace(text: string, render: (expression: MathExpression) => string): string;
}

/**
 * Protect math before Markdown sees it, while leaving code spans and fences untouched.
 * With `prices`, a single `$` must touch its formula and a closing one is not followed by
 * a digit (Section 12 of MCF 1.2), so that "$5 and $10" stays text.
 */
export function protectMath(source: string, prices = false): ProtectedMath {
  const expressions: MathExpression[] = [];
  let tokenPrefix = 'MCFMATH';
  while (source.includes(tokenPrefix)) tokenPrefix += 'X';
  let output = '';
  let index = 0;
  while (index < source.length) {
    const fence = fenceAt(source, index);
    if (fence) {
      output += source.slice(index, fence.end);
      index = fence.end;
      continue;
    }
    if (source[index] === '`') {
      const run = source.slice(index).match(/^`+/)![0];
      const end = source.indexOf(run, index + run.length);
      if (end >= 0) {
        const finish = end + run.length;
        output += source.slice(index, finish);
        index = finish;
        continue;
      }
    }
    if (source[index] !== '$' || (index > 0 && source[index - 1] === '\\')) {
      output += source[index++];
      continue;
    }
    const display = source.startsWith('$$', index);
    const delimiter = display ? '$$' : '$';
    const end =
      prices && !display
        ? closingDollar(source, index)
        : closingDelimiter(source, index + delimiter.length, delimiter);
    if (end < 0 || (!display && source.slice(index + 1, end).includes('\n'))) {
      output += source[index++];
      continue;
    }
    const number =
      expressions.push({
        source: source.slice(index + delimiter.length, end),
        displayMode: display,
      }) - 1;
    output += `${tokenPrefix}${number}END`;
    index = end + delimiter.length;
  }
  const token = new RegExp(`${tokenPrefix}(\\d+)END`, 'g');
  const replace: ProtectedMath['replace'] = (text, render) =>
    text.replace(token, (_match, number: string) => render(expressions[Number(number)]));
  return {
    source: output,
    expressions,
    replace,
    unprotect: (text) =>
      replace(text, ({ source: tex, displayMode }) => (displayMode ? `$$${tex}$$` : `$${tex}$`)),
  };
}
