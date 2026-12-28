import { BlockScanner, type Fence } from './blocks.js';

/** A fenced block of an activity body whose info string the caller asked for. */
export interface BodyFence {
  info: string;
  marker: Fence['marker'];
  content: string;
  /** Index of the opening line in the body, and of the closing line. */
  start: number;
  end: number;
}
export interface RawActivity {
  header: string;
  /** 1-based line of the file where the header text starts. */
  headerLine: number;
  /** Lines between the header and the end marker. */
  body: string[];
  bodyLine: number;
  fences: BodyFence[];
}
export interface RawLesson {
  frontmatter: string;
  activities: RawActivity[];
}
export type GrammarFault =
  'frontmatter' | 'outside' | 'header' | 'unterminated' | 'nested' | 'empty';
export type ReportGrammarFault = (fault: GrammarFault, message: string, line: number) => void;

export interface GrammarOptions {
  /** Info strings of the fences to return. */
  infos: ReadonlySet<string>;
  /** MCF 1.0 has no lexical grammar: accept white space after a marker. */
  lenient?: boolean;
}

const OPEN = ':::mcf-activity';
const CLOSE = ':::mcf-end';

/** Split a lesson as Section 10 of the specification describes. */
export function readLesson(
  source: string,
  options: GrammarOptions,
  onFault: ReportGrammarFault,
): RawLesson | undefined {
  let faults = 0;
  const report: ReportGrammarFault = (...fault) => {
    faults++;
    onFault(...fault);
  };
  source = source.replace(/\r\n/g, '\n');
  const lone = source.indexOf('\r');
  if (lone >= 0) {
    report(
      'frontmatter',
      'A lone carriage return is not a line ending.',
      source.slice(0, lone).split('\n').length,
    );
    return;
  }
  const lines = source.split('\n');
  const marker = (index: number) => (options.lenient ? lines[index].trimEnd() : lines[index]);
  if (lines[0] !== '---') {
    report('frontmatter', 'Lesson must begin with YAML frontmatter delimited by ---.', 1);
    return;
  }
  const endFront = lines.indexOf('---', 1);
  if (endFront < 0) {
    report('frontmatter', 'Lesson frontmatter is not closed by ---.', 1);
    return;
  }
  const activities: RawActivity[] = [];
  let cursor = endFront + 1;
  let reportedOutside = false;
  while (cursor < lines.length) {
    if (marker(cursor) === OPEN) {
      const headerLine = cursor + 1;
      const start = ++cursor;
      while (cursor < lines.length && marker(cursor) !== ':::') cursor++;
      if (cursor >= lines.length) {
        report('unterminated', 'The activity header is not closed by :::.', headerLine);
        return { frontmatter: lines.slice(1, endFront).join('\n'), activities };
      }
      const header = lines.slice(start, cursor).join('\n');
      const bodyStart = ++cursor;
      const fences: BodyFence[] = [];
      const scanner = new BlockScanner();
      let open: { fence: Fence; start: number } | undefined;
      let depth = 1;
      for (; cursor < lines.length; cursor++) {
        if (!scanner.fence) {
          if (marker(cursor) === CLOSE && --depth === 0) break;
          if (marker(cursor) === OPEN) {
            report('nested', 'Activities cannot nest.', cursor + 1);
            depth++;
          }
        }
        const line = scanner.push(lines[cursor]);
        if (line.kind === 'open') open = { fence: line.fence, start: cursor };
        else if (line.kind === 'close' && open) {
          if (options.infos.has(open.fence.info)) {
            const indent = /^ */.exec(lines[open.start])![0].length;
            const strip = new RegExp(`^ {0,${indent}}`);
            fences.push({
              info: open.fence.info,
              marker: open.fence.marker,
              content: lines
                .slice(open.start + 1, cursor)
                .map((text) => text.replace(strip, ''))
                .join('\n'),
              start: open.start - bodyStart,
              end: cursor - bodyStart,
            });
          }
          open = undefined;
        }
      }
      if (cursor >= lines.length) {
        report(
          'unterminated',
          scanner.fence
            ? `The code fence of line ${open!.start + 1} is not closed, so the activity has no end.`
            : `The activity has no ${CLOSE} marker.`,
          scanner.fence ? open!.start + 1 : headerLine,
        );
        break;
      }
      activities.push({
        header,
        headerLine: start + 1,
        body: lines.slice(bodyStart, cursor),
        bodyLine: bodyStart + 1,
        fences,
      });
      cursor++;
      reportedOutside = false;
      continue;
    }
    // Blank lines and complete comments; a comment may span lines.
    let rest = lines[cursor];
    const line = cursor + 1;
    let outside = false;
    while (/\S/.test(rest)) {
      rest = rest.trimStart();
      if (!rest.startsWith('<!--')) {
        outside = true;
        break;
      }
      rest = rest.slice(4);
      while (!rest.includes('-->') && cursor + 1 < lines.length) rest = lines[++cursor];
      const end = rest.indexOf('-->');
      if (end < 0) {
        outside = true;
        break;
      }
      rest = rest.slice(end + 3);
    }
    if (outside && !reportedOutside) {
      report(
        'outside',
        `Content outside an activity container near "${lines[line - 1].trim().slice(0, 40)}".`,
        line,
      );
      reportedOutside = true;
    }
    cursor++;
  }
  if (!activities.length && !faults)
    report('empty', 'Lesson must contain at least one activity.', endFront + 1);
  return { frontmatter: lines.slice(1, endFront).join('\n'), activities };
}
