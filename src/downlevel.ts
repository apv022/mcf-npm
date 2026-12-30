/** Writing MCF 1.1 from MCF 1.2-rc.1 (Section 36 of the 1.2-rc.1 specification). */
import fs from 'node:fs/promises';
import path from 'node:path';
import { stringify } from 'yaml';
import { BlockScanner } from './blocks.js';
import { readLesson, type BodyFence } from './lesson-grammar.js';
import type {
  Activity,
  CompletionCondition,
  CompletionExpression,
  Figure,
  McfPackage,
  Question,
  Steps,
} from './model.js';
import { ValidationError } from './model.js';
import { validatePackage } from './package.js';
import { equal } from './schema.js';
import { evaluationOf, isBlank } from './scoring.js';
import { diagnostic, parseYaml } from './yaml-profile.js';

export interface DownlevelEntry {
  file: string;
  object: string;
  type: string;
  lost: string;
}
export interface DownlevelResult {
  /** Every file of the 1.1 package by its package path. */
  files: Map<string, Uint8Array>;
  report: DownlevelEntry[];
}

type Checked = Omit<Question, 'points' | 'required'>;

// ------------------------------------------------------------------------------- YAML

/** YAML in which every reader sees the same values: all strings are quoted. */
const writeYaml = (value: unknown): string =>
  stringify(value, { defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN', lineWidth: 0 });
const read12 = (text: string) =>
  parseYaml(text, '', [], undefined, { strictScalars: true }).value as Record<string, any>;
/** Keep the text where 1.1 reads the same value from it. */
function keepYaml(text: string, value: unknown): string {
  const own = parseYaml(text, '', []);
  return own.valid && equal(own.value, value) ? text : writeYaml(value).trimEnd();
}

// --------------------------------------------------------------------------- Markdown

const plainText = (text: string) =>
  text
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[\\`*_[\]<>$#|~&]/g, '\\$&');
const longestRun = (text: string) =>
  Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
function codeSpan(text: string): string {
  const ticks = '`'.repeat(longestRun(text) + 1);
  const space = /^[` ]|[` ]$/.test(text) ? ' ' : '';
  return `${ticks}${space}${text}${space}${ticks}`;
}
function codeBlock(text: string, info = ''): string {
  const ticks = '`'.repeat(Math.max(3, longestRun(text) + 1));
  return `${ticks}${info}\n${text.replace(/\n+$/, '')}\n${ticks}`;
}
const trimmed = (text: string) => text.replace(/\s+$/u, '');

/** Code that a 1.1 reader could take for a question gets the info string `text`. */
const asText = (line: string) => line.replace(/([`~]{3,})[ \t]*mcf-[^`~]*$/, '$1text');
function noQuestions(line: string, scanner: BlockScanner): string {
  scanner.push(line);
  return scanner.opened?.info.startsWith('mcf-') ? asText(line) : line;
}
/** Inserted text must not look like a container marker or an MCF fence, nor leave a fence open. */
function safeLines(text: string): string {
  const scanner = new BlockScanner();
  const lines = text.split('\n').map((line) => {
    const inCode = !!scanner.fence;
    const result = noQuestions(line, scanner);
    return !inCode && [':::mcf-activity', ':::', ':::mcf-end'].includes(line)
      ? `&#58;${line.slice(1)}`
      : result;
  });
  if (scanner.fence) lines.push(scanner.fence.marker.repeat(scanner.fence.length));
  return lines.join('\n');
}
/** One rich value among other blocks; undefined when it is missing or blank. */
const inserted = (text: string | undefined) =>
  text === undefined || isBlank(text) ? undefined : safeLines(trimmed(text));
const labelled = (label: string, text: string | undefined) =>
  text === undefined || isBlank(text) ? undefined : inserted(`*${label}:* ${text}`);
const heading = (title: string | undefined) =>
  title === undefined || isBlank(title) ? undefined : `**${trimmed(title)}**`;
const bullets = (items: string[]) =>
  items.map((item) => `- ${trimmed(item).replace(/\n/g, '\n  ')}`).join('\n');
/** Paragraph blocks joined by one blank line; empty parts are left out. */
const paragraphs = (parts: Array<string | undefined | false>) =>
  parts
    .filter((part): part is string => typeof part === 'string' && !isBlank(part))
    .map(trimmed)
    .join('\n\n');

// ------------------------------------------------------------------- figures and steps

function figureText(figure: Figure, lessonFile: string): string {
  const { fallback } = figure;
  const table = fallback?.table;
  const row = (cells: ReadonlyArray<string | number>) =>
    `| ${cells.map((value) => trimmed(String(value)).replace(/\n/g, ' ').replace(/\|/g, '\\|')).join(' | ')} |`;
  return paragraphs([
    heading(figure.title),
    fallback?.image
      ? `![${plainText(figure.description)}](${imageTarget(fallback.image, lessonFile)})`
      : plainText(figure.description),
    table &&
      [row(table.columns), row(table.columns.map(() => '---')), ...table.rows.map(row)].join('\n'),
    inserted(fallback?.text),
    inserted(figure.caption),
  ]);
}
function imageTarget(target: string, lessonFile: string): string {
  if (!target.startsWith('asset:'))
    target = path.posix.relative(path.posix.dirname(lessonFile), target);
  return /[\s()]/.test(target) ? `<${target}>` : target;
}

const textsOf = (items: ReadonlyArray<{ id: string; text: string }> | undefined) =>
  new Map((items ?? []).map((item) => [item.id, trimmed(item.text)]));

function answerText(question: Checked, figures: ReadonlyMap<string, Figure>): string {
  const answer = question.answer as any;
  switch (question.type) {
    case 'multiple_choice':
    case 'multiple_select':
      return question
        .options!.filter((option) => [answer].flat().includes(option.id))
        .map((option) => trimmed(option.text))
        .join('; ');
    case 'true_false':
      return answer ? 'True' : 'False';
    case 'numeric':
      return `${answer}${question.unit === undefined ? '' : ` ${plainText(question.unit)}`}`;
    case 'short_answer':
      return plainText(question.answers?.[0] ?? answer);
    case 'matching': {
      const responses = textsOf(question.responses);
      return question
        .premises!.map((item) => `${trimmed(item.text)} → ${responses.get(answer[item.id])}`)
        .join('; ');
    }
    case 'ordering': {
      const items = textsOf(question.items);
      return answer.map((id: string) => items.get(id)).join(' → ');
    }
    case 'expression':
      return codeSpan(String(answer));
    case 'matrix':
      return codeSpan(`[${answer.map((row: unknown[]) => row.join(', ')).join('; ')}]`);
    case 'manipulative':
      return (figures.get(question.figure!)?.parameters ?? [])
        .filter((parameter) => Object.hasOwn(answer, parameter.id))
        .map((parameter) => `${parameter.id} = ${answer[parameter.id]}`)
        .join(', ');
    default:
      return '';
  }
}

function stepsText(steps: Steps, figures: ReadonlyMap<string, Figure>): string {
  return paragraphs([
    heading(steps.title),
    inserted(steps.introduction),
    ...steps.steps.flatMap((step, index) => {
      const check = step.check as Checked | undefined;
      const title = step.title === undefined || isBlank(step.title) ? '' : `: ${step.title}`;
      return [
        heading(`Step ${index + 1}${title}`),
        inserted(step.content),
        labelled('Hint', step.hint),
        ...(check
          ? [
              labelled('Check', check.prompt),
              inserted(
                bullets(
                  [check.options, check.premises, check.responses, check.items]
                    .flatMap((list) => list ?? [])
                    .map((item) => item.text),
                ),
              ),
              labelled('Answer', answerText(check, figures)),
              inserted(check.explanation),
            ]
          : []),
      ];
    }),
    inserted(steps.conclusion),
  ]);
}

// --------------------------------------------------------------------------- questions

const KEPT = ['id', 'prompt', 'hint', 'required', 'learning_outcomes', 'extensions'];

/** The 1.1 question for a decoded question, and what was lost; undefined when nothing was. */
function convertQuestion(
  source: Record<string, any>,
  figures: ReadonlyMap<string, Figure>,
): { value: Record<string, unknown>; lost: string } | undefined {
  const question = source as unknown as Checked;
  const kept = Object.fromEntries(
    KEPT.flatMap((key) => (key in source ? [[key, source[key]]] : [])),
  );
  switch (question.type) {
    case 'expression':
    case 'matrix':
    case 'manipulative':
      return {
        lost: 'automatic evaluation',
        value: {
          ...kept,
          type: 'open_response',
          points: 0,
          explanation: paragraphs([
            `**Answer:** ${answerText(question, figures)}`,
            question.explanation,
          ]),
        },
      };
    case 'observation':
      return {
        lost: 'structured response',
        value: {
          ...kept,
          prompt: paragraphs([
            inserted(question.prompt),
            '*Record:*',
            bullets(
              question.columns!.map(
                ({ label, unit }) =>
                  `${trimmed(label)}${unit === undefined ? '' : ` (${plainText(unit)})`}`,
              ),
            ),
          ]),
          type: 'open_response',
          points: 0,
          ...(question.explanation === undefined ? {} : { explanation: question.explanation }),
        },
      };
    case 'code': {
      const line = (text: string) => (text ? codeSpan(text.replace(/\r?\n/g, '\\n')) : '(empty)');
      const tests = question.tests?.map((item) =>
        [
          item.description && trimmed(item.description),
          item.input !== undefined && `input ${line(item.input)}`,
          `expected ${line(item.expected)}`,
        ]
          .filter(Boolean)
          .join('; '),
      );
      const { solution, starter } = question;
      const explanation = paragraphs([
        ...(solution === undefined || isBlank(solution)
          ? []
          : ['**Solution:**', codeBlock(solution)]),
        question.explanation,
      ]);
      return {
        lost: 'structured response',
        value: {
          ...kept,
          prompt: paragraphs([
            inserted(question.prompt),
            `*Language:* ${plainText(question.language!)}`,
            starter !== undefined && !isBlank(starter) && codeBlock(starter),
            ...(tests?.length ? ['*Tests:*', bullets(tests)] : []),
          ]),
          type: 'essay',
          ...('points' in source ? { points: source.points } : {}),
          evaluation: question.evaluation ?? 'manual',
          ...(explanation ? { explanation } : {}),
        },
      };
    }
    default: {
      if (!('feedback_cases' in source) && !('figure' in source)) return;
      const value = { ...source };
      delete value.feedback_cases;
      delete value.figure;
      return { lost: 'feedback_cases or figure link', value };
    }
  }
}

/** What a report says was lost, with the extensions that disappear with a block. */
function lostWith(what: string, parts: ReadonlyArray<object | undefined>): string {
  const names = parts.flatMap((part) =>
    Object.keys((part as { extensions?: object } | undefined)?.extensions ?? {}),
  );
  return names.length ? `${what}; the extensions ${[...new Set(names)].join(', ')}` : what;
}

const scores = (question: Checked & { points?: number }) =>
  (question.points ?? 1) > 0 && ['automatic', 'manual'].includes(evaluationOf(question));

// ----------------------------------------------------------------------------- lessons

const INFOS = new Set(['mcf-question', 'mcf-question-ref', 'mcf-figure', 'mcf-steps']);

function convertLesson(text: string, file: string, report: DownlevelEntry[]): string {
  const raw = readLesson(text, { infos: INFOS }, () => undefined)!;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const add = (object: string, type: string, lost: string) =>
    report.push({ file, object, type, lost });
  /** Replacements of line ranges [from, to), found in document order. */
  const edits: Array<{ from: number; to: number; text: string }> = [];
  const decoded = (fence: BodyFence) => read12(fence.content);
  const fencesOf = (info: string) =>
    raw.activities.flatMap((item) =>
      item.fences.filter((f) => f.info === info && f.marker === '`'),
    );
  const figures = new Map(
    fencesOf('mcf-figure').map((fence) => {
      const figure = decoded(fence) as unknown as Figure;
      return [figure.id, figure];
    }),
  );
  const converted = new Set<string>();
  const unscored = new Map<string, string>();
  for (const item of raw.activities) {
    const header = read12(item.header) as unknown as Activity;
    let scored = false;
    let scoredBefore = false;
    for (const fence of item.fences) {
      if (fence.marker !== '`') continue;
      const value = decoded(fence);
      let replacement: string | undefined;
      if (fence.info === 'mcf-figure') {
        const figure = value as unknown as Figure;
        replacement = figureText(figure, file);
        add(figure.id, 'figure', lostWith('interaction', [figure]));
      } else if (fence.info === 'mcf-steps') {
        const steps = value as unknown as Steps;
        replacement = stepsText(steps, figures);
        add(
          steps.id,
          'steps',
          lostWith('step-by-step display', [steps, ...steps.steps.map((step) => step.check)]),
        );
      } else if (fence.info === 'mcf-question-ref') {
        scored = scoredBefore = true;
        const yaml = keepYaml(fence.content, value);
        if (yaml !== fence.content) replacement = codeBlock(yaml, fence.info);
      } else {
        const result = convertQuestion(value, figures);
        if (result) {
          add(value.id, value.type, result.lost);
          if (result.lost === 'automatic evaluation') converted.add(value.id);
        }
        scoredBefore ||= scores(value as Question);
        scored ||= scores((result?.value ?? value) as unknown as Question);
        const yaml = result ? writeYaml(result.value) : keepYaml(fence.content, value);
        if (yaml !== fence.content) replacement = codeBlock(yaml, 'mcf-question');
      }
      if (replacement === undefined) continue;
      const from = item.bodyLine - 1 + fence.start;
      const to = item.bodyLine - 1 + fence.end + 1;
      // The blocks stand between blank lines, which the fence did not need.
      if (fence.info === 'mcf-figure' || fence.info === 'mcf-steps') {
        if (lines[from - 1]?.trim() && fence.start > 0) replacement = `\n${replacement}`;
        if (lines[to]?.trim() && fence.end + 1 < item.body.length) replacement += '\n';
      }
      edits.push({ from, to, text: replacement });
    }
    // Other code whose info string looks like MCF, between the fences that were read.
    const own = item.fences.filter((fence) => fence.marker === '`');
    let scanner = new BlockScanner();
    item.body.forEach((line, index) => {
      if (own.some((fence) => index >= fence.start && index <= fence.end)) {
        scanner = new BlockScanner();
        return;
      }
      const text = noQuestions(line, scanner);
      const from = item.bodyLine - 1 + index;
      if (text !== line) edits.push({ from, to: from + 1, text });
    });
    const drop = scoredBefore && !scored && ['practice', 'assessment'].includes(header.type);
    if (drop) unscored.set(header.id, header.type);
    const value: Record<string, unknown> = { ...header };
    if (drop && header.passing_score !== undefined) {
      delete value.passing_score;
      add(header.id, header.type, 'passing_score');
    }
    edits.push({
      from: item.headerLine - 1,
      to: item.headerLine - 1 + item.header.split('\n').length,
      text:
        drop && header.passing_score !== undefined
          ? writeYaml(value).trimEnd()
          : keepYaml(item.header, value),
    });
  }
  const front = read12(raw.frontmatter);
  let changed = false;
  const condition = (entry: CompletionCondition): CompletionCondition => {
    if (entry.requirement !== 'passed') return entry;
    const requirement =
      entry.question !== undefined && converted.has(entry.question)
        ? 'answered'
        : entry.activity !== undefined && unscored.has(entry.activity)
          ? 'attempted'
          : undefined;
    if (!requirement) return entry;
    changed = true;
    add((entry.question ?? entry.activity)!, 'completion', 'passed condition');
    const { minimum_score: _minimum, ...rest } = entry;
    return { ...rest, requirement };
  };
  const expression = (value: CompletionExpression): CompletionExpression =>
    Object.fromEntries(
      Object.entries(value).map(([key, list]) => [
        key,
        (list as Array<CompletionExpression | CompletionCondition>).map((entry) =>
          'requirement' in entry ? condition(entry) : expression(entry),
        ),
      ]),
    );
  if (front.completion) {
    const completion = expression(front.completion);
    if (changed) front.completion = completion;
  }
  edits.push({
    from: 1,
    to: 1 + raw.frontmatter.split('\n').length,
    text: changed ? writeYaml(front).trimEnd() : keepYaml(raw.frontmatter, front),
  });
  for (const { from, to, text: replacement } of edits.sort((a, b) => b.from - a.from))
    lines.splice(from, to - from, ...replacement.split('\n'));
  return lines.join('\n');
}

// ----------------------------------------------------------------------------- package

const encoder = new TextEncoder();

async function listFiles(root: string, folder = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(path.join(root, folder), { withFileTypes: true })) {
    const name = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...(await listFiles(root, name)));
    else if (entry.isFile()) found.push(name);
  }
  return found.sort();
}
const lessonFiles = (value: McfPackage): string[] =>
  value.kind === 'course'
    ? value.chapters.flatMap((chapter) => chapter.lessons.map((lesson) => lesson.source))
    : value.kind === 'module'
      ? value.lessons.map((lesson) => lesson.source)
      : value.kind === 'lesson'
        ? [value.entry]
        : [];

/**
 * Convert a valid 1.2-rc.1 package into a 1.1 package. It loses interaction and automatic
 * scoring, never text; the report names every changed object. Ask the author for a new
 * package version before publishing the result.
 */
export async function downlevel(input: string): Promise<DownlevelResult> {
  const result = await validatePackage(input, { expectedVersion: '1.2-rc.1' });
  if (!result.valid || !result.package) throw new ValidationError(result.diagnostics);
  const source = result.package;
  const files = new Map<string, Uint8Array>();
  for (const file of await listFiles(source.root))
    files.set(file, await fs.readFile(path.join(source.root, file)));
  const text = (file: string) => new TextDecoder().decode(files.get(file)!);
  const write = (file: string, value: string) => files.set(file, encoder.encode(value));
  const report: DownlevelEntry[] = [];

  write('manifest.yaml', writeYaml({ ...read12(text('manifest.yaml')), mcf: '1.1' }));
  if (source.kind === 'course')
    for (const chapter of source.chapters) {
      const file = `${chapter.source}/chapter.yaml`;
      write(file, keepYaml(text(file), read12(text(file))));
    }
  for (const file of new Set(lessonFiles(source)))
    write(file, convertLesson(text(file), file, report));
  if (source.kind === 'question_bank') {
    const bank = read12(text(source.entry));
    let changed = false;
    bank.questions = bank.questions.map((question: Record<string, any>) => {
      const converted = convertQuestion(question, new Map());
      if (!converted) return question;
      changed = true;
      report.push({
        file: source.entry,
        object: question.id,
        type: question.type,
        lost: converted.lost,
      });
      return converted.value;
    });
    write(source.entry, changed ? writeYaml(bank) : keepYaml(text(source.entry), bank));
  }
  return { files, report };
}

/** Write the files of a package into a new or empty folder. */
export async function writePackage(
  files: ReadonlyMap<string, Uint8Array>,
  folder: string,
): Promise<void> {
  await fs.mkdir(folder, { recursive: true });
  if ((await fs.readdir(folder)).length)
    throw new ValidationError([
      diagnostic('MCF_OPERATIONAL_FAILURE', folder, 'The output folder is not empty.'),
    ]);
  for (const [file, data] of files) {
    const target = path.join(folder, ...file.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
  }
}
