/** Label text, Section 28.8: plain text with subscripts and superscripts. It has no errors. */
export interface Run {
  text: string;
  script: 'base' | 'sub' | 'sup';
}

const SCRIPT = /([_^])(?:\{((?:\\[_^{}\\]|[^}\\])*)\}|([^{}_^\\\s]))|\\([_^{}\\])/gu;

export function parseLabel(source: string): Run[] {
  const runs: Run[] = [];
  const base = (text: string) => {
    if (!text) return;
    const last = runs.at(-1);
    if (last?.script === 'base') last.text += text;
    else runs.push({ text, script: 'base' });
  };
  let position = 0;
  for (const match of source.matchAll(SCRIPT)) {
    base(source.slice(position, match.index));
    position = match.index + match[0].length;
    if (match[4]) base(match[4]);
    else {
      const text = match[3] ?? match[2]!.replace(/\\(.)/gsu, '$1');
      if (text) runs.push({ text, script: match[1] === '_' ? 'sub' : 'sup' });
    }
  }
  base(source.slice(position));
  return runs;
}

/** For names read aloud and for text-only places. */
export const labelText = (source: string): string =>
  parseLabel(source)
    .map(({ text }) => text)
    .join('');
