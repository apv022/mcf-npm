/** Parser and validator of MCF 1.1 and MCF 1.2-rc.1 packages. */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readLesson, type BodyFence, type GrammarFault } from './lesson-grammar.js';
import type {
  Activity,
  ActivityType,
  Asset,
  Block,
  Chapter,
  CompletionExpression,
  Diagnostic,
  ExtensionMap,
  Lesson,
  McfPackage,
  McfVersion,
  Option,
  PackageKind,
  Question,
  QuestionBankPackage,
  QuestionReference,
  Rubric,
  TextItem,
} from './model.js';
import { validPackagePath } from './package-reader.js';
import {
  isRemoteReference,
  isUnsafeReference,
  lessonFields,
  localTarget,
  markdownReferences,
  questionFields,
  resolvePackagePath,
  rubricFields,
} from './references.js';
import { evaluationOf } from './scoring.js';
import { validateSchema, type SchemaError, type SchemaSet } from './schema.js';
import { schemas as schemas11 } from './schemas11.js';
import type * as Version12 from './version12.js';
import {
  diagnostic,
  object,
  parseYaml,
  type Data,
  type YamlPath,
  type YamlResult,
} from './yaml-profile.js';

const KINDS: PackageKind[] = ['course', 'module', 'lesson', 'question_bank', 'asset_collection'];
const ACTIVITY_TYPES = new Set(['notes', 'practice', 'assessment', 'assignment']);
const QUESTION_TYPES_11 = [
  'multiple_choice',
  'multiple_select',
  'true_false',
  'numeric',
  'short_answer',
  'essay',
  'open_response',
  'matching',
  'ordering',
];
const QUESTION_TYPES_12 = [
  ...QUESTION_TYPES_11,
  'expression',
  'matrix',
  'manipulative',
  'observation',
  'code',
];

/** What every part of one package shares. */
export interface Context {
  version: Exclude<McfVersion, '1.0'>;
  issues: Diagnostic[];
  supportedExtensions: ReadonlySet<string>;
  /** Folder of the package; without it no file exists. */
  root?: string;
  assets: Asset[];
  rubrics: Rubric[];
  /** The rules of 1.2, loaded only for a package that needs them. */
  v12?: typeof Version12;
  /** Questions with a reported fault: rules that build on a sound question skip them. */
  faulty: WeakSet<Question>;
}
export function context(options: Partial<Context> = {}): Context {
  return {
    version: options.v12 ? '1.2-rc.1' : '1.1',
    issues: [],
    supportedExtensions: new Set(),
    assets: [],
    rubrics: [],
    faulty: new WeakSet(),
    ...options,
  };
}
export const schemasOf = (ctx: Context): SchemaSet => ctx.v12?.schemas ?? schemas11;

/** Reports the faults of one object, with its file, its ID, and the line of a field. */
export interface Reporter {
  ctx: Context;
  file: string;
  objectId?: string;
  /** Path of the object in its YAML document. */
  at?: YamlPath;
  yaml?: Pick<YamlResult, 'locate'>;
}
export function report(to: Reporter, code: string, message: string, at: YamlPath = []): void {
  to.ctx.issues.push(
    diagnostic(
      code,
      to.file,
      message,
      'error',
      to.objectId,
      to.yaml?.locate([...(to.at ?? []), ...at]),
    ),
  );
}
const field = (at: YamlPath) =>
  at.map((key, i) => (typeof key === 'number' ? `[${key}]` : i ? `.${key}` : key)).join('');

/** The portable code of a schema fault inside an object whose own code is `base`. */
function schemaCode(error: SchemaError, base: string, value: unknown, strict = false): string {
  const inner = error.definitions.at(-1)!;
  // In 1.2 the code tells about the ID of the question alone, and only when it is text.
  if (strict && base === 'MCF_QUESTION_FIELDS_INVALID' && inner === 'id')
    return error.path.length === 1 && error.path[0] === 'id' && typeof value === 'string'
      ? 'MCF_ID_INVALID'
      : base;
  if (base === 'MCF_FIGURE_FIELDS_INVALID' || base === 'MCF_STEPS_INVALID') {
    // Section 37.1 of MCF 1.2: the code tells the part of the figure, not the kind of fault.
    if (error.definitions.includes('extensions') && error.keyword === 'propertyNames')
      return 'MCF_EXTENSION_NAME_INVALID';
    if (base === 'MCF_STEPS_INVALID') return base;
    const part = error.path[0];
    return part === 'model'
      ? 'MCF_MODEL_INVALID'
      : part === 'datasets'
        ? 'MCF_DATASET_INVALID'
        : base;
  }
  if (error.keyword === 'propertyNames' && inner === 'extensions')
    return 'MCF_EXTENSION_NAME_INVALID';
  if (inner === 'id' && !(error.keyword === 'type' && error.path[0] === 'answer'))
    return 'MCF_ID_INVALID';
  if (inner === 'language') return 'MCF_LANGUAGE_INVALID';
  if (error.keyword === 'pattern' && typeof value === 'string') {
    const key = error.path.filter((part) => typeof part === 'string').at(-1);
    if (['source', 'lessons', 'cover'].includes(key!) || inner === 'safePath')
      return pathCode(value);
  }
  if (inner.startsWith('rubric') && inner !== 'rubrics') return 'MCF_RUBRIC_INVALID';
  if (inner.startsWith('completion') && base !== 'MCF_QUESTION_FIELDS_INVALID')
    return 'MCF_COMPLETION_INVALID';
  return base;
}
const pathCode = (value: string) =>
  value.split(/[/\\]/).includes('..') ? 'MCF_PATH_TRAVERSAL' : 'MCF_PATH_INVALID';
const at = (value: unknown, path: YamlPath): unknown =>
  path.reduce<any>((item, key) => (item === null || item === undefined ? item : item[key]), value);

/** Validate against a published schema and report the faults, which are returned as well. */
export function shapeFaults(
  to: Reporter,
  base: string,
  value: unknown,
  document: string,
  definition?: string,
): SchemaError[] {
  const errors = validateSchema(schemasOf(to.ctx), document, value, definition);
  for (const error of errors) {
    const where = field(error.path);
    report(
      to,
      schemaCode(error, base, at(value, error.path), !!to.ctx.v12),
      where ? `${where}: ${error.message}` : error.message,
      error.path,
    );
  }
  return errors;
}
/** Whether the object has the shape that a published schema describes. */
export const shape = (...args: Parameters<typeof shapeFaults>): boolean =>
  !shapeFaults(...args).length;

export function duplicate(to: Reporter, code: string, ids: string[], label: string, at?: YamlPath) {
  const repeated = ids.find((value, index) => ids.indexOf(value) !== index);
  if (repeated !== undefined) report(to, code, `${label} "${repeated}" occurs more than once.`, at);
}

/** Report extensions that this package cannot interpret. False if a required one is among them. */
export function extensions(to: Reporter, value: unknown): boolean {
  let supported = true;
  for (const [name, entry] of Object.entries((object(value) ?? {}) as ExtensionMap)) {
    if (to.ctx.supportedExtensions.has(name)) continue;
    if (entry.required) supported = false;
    to.ctx.issues.push(
      diagnostic(
        entry.required
          ? 'MCF_EXTENSION_REQUIRED_UNSUPPORTED'
          : 'MCF_EXTENSION_OPTIONAL_UNSUPPORTED',
        to.file,
        `${entry.required ? 'Required' : 'Optional'} extension "${name}" is not supported.`,
        entry.required ? 'error' : 'info',
        to.objectId,
        to.yaml?.locate([...(to.at ?? []), 'extensions', name]),
      ),
    );
  }
  return supported;
}

// ------------------------------------------------------------------------------- files

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export async function readText(root: string, file: string): Promise<string> {
  return UTF8.decode(await fs.readFile(path.join(root, ...file.split('/'))));
}
/** Check that a package path names an existing file (or folder). Returns whether it does. */
export async function packageFile(
  to: Reporter,
  relative: string,
  at: YamlPath = [],
  directory = false,
): Promise<boolean> {
  if (!validPackagePath(relative)) {
    report(to, pathCode(relative), `Invalid package path "${relative}".`, at);
    return false;
  }
  const { root } = to.ctx;
  try {
    if (!root) throw new Error();
    const absolute = path.join(root, ...relative.split('/'));
    const stat = await fs.stat(absolute);
    const [realRoot, real] = await Promise.all([fs.realpath(root), fs.realpath(absolute)]);
    const inside = path.relative(realRoot, real);
    if (inside.startsWith('..') || path.isAbsolute(inside)) {
      report(to, 'MCF_PATH_TRAVERSAL', `Path escapes the package root: ${relative}`, at);
      return false;
    }
    if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error();
    return true;
  } catch {
    report(
      to,
      'MCF_FILE_MISSING',
      `Referenced ${directory ? 'folder' : 'file'} does not exist: ${relative}`,
      at,
    );
    return false;
  }
}
/** Read a package file as text; undefined after a fault, which is reported with `code`. */
export async function packageText(
  to: Reporter,
  relative: string,
  code: string,
  at: YamlPath = [],
): Promise<string | undefined> {
  if (!(await packageFile(to, relative, at))) return;
  try {
    return await readText(to.ctx.root!, relative);
  } catch {
    report({ ctx: to.ctx, file: relative }, code, 'The file is not UTF-8 text.');
    return;
  }
}

// --------------------------------------------------------------------------- questions

const definitionName = (type: string) =>
  type.replace(/_([a-z])/g, (_all, letter: string) => letter.toUpperCase());

/** The rules of Section 14 that a schema cannot express, for the types of 1.1. */
function questionRules(to: Reporter, question: Data): void {
  const strict = !!to.ctx.v12;
  const invalid = (message: string, at?: YamlPath) =>
    report(to, 'MCF_QUESTION_FIELDS_INVALID', message, at);
  const unresolved = (message: string) =>
    report(to, 'MCF_QUESTION_ANSWER_REFERENCE_INVALID', message, ['answer']);
  const ids = (key: string) => ((question[key] ?? []) as TextItem[]).map((item) => item.id);
  for (const key of ['premises', 'responses', 'items'])
    duplicate(to, 'MCF_QUESTION_DUPLICATE_ITEM_ID', ids(key), 'Item ID', [key]);
  duplicate(to, 'MCF_QUESTION_DUPLICATE_OPTION_ID', ids('options'), 'Option ID', ['options']);
  switch (question.type) {
    case 'multiple_choice': {
      const options = question.options as Option[];
      const answer = options.find((option) => option.id === question.answer);
      if (!answer) unresolved(`The answer refers to "${question.answer}", which is no option.`);
      if (options.some((option) => option.weight !== undefined)) {
        if (options.some((option) => option.weight === undefined))
          invalid('Either every option has a weight or none has.', ['options']);
        else if (answer && answer.weight !== 1)
          invalid('The answer option must have weight 1.', ['options']);
      }
      break;
    }
    case 'multiple_select':
      for (const answer of question.answer as string[])
        if (!ids('options').includes(answer))
          unresolved(`The answer refers to "${answer}", which is no option.`);
      break;
    case 'numeric':
      if (question.answer === 0 && relativeOnly(question.tolerance))
        invalid('An answer of zero cannot use a relative tolerance alone.', ['tolerance']);
      break;
    case 'essay':
    case 'open_response':
      if (Number(question.minimum_keywords ?? 0) > ((question.keywords ?? []) as []).length)
        invalid('minimum_keywords must not exceed the number of keywords.', ['minimum_keywords']);
      break;
    case 'matching': {
      const answer = question.answer as Record<string, string>;
      const premises = ids('premises');
      for (const premise of premises)
        if (!Object.hasOwn(answer, premise)) unresolved(`The answer has no pair for "${premise}".`);
      for (const [premise, response] of Object.entries(answer))
        if (!premises.includes(premise) || !ids('responses').includes(response))
          unresolved(`The pair "${premise}: ${response}" names an unknown item.`);
      const used = Object.values(answer);
      if (!question.reuse_responses && new Set(used).size !== used.length)
        invalid('A response is used twice without reuse_responses.', ['answer']);
      break;
    }
    case 'ordering': {
      const answer = question.answer as string[];
      const items = ids('items');
      // Beside repeated items only an unknown name is a fault of the answer itself.
      const repeated = strict && new Set(items).size !== items.length;
      if (
        (!repeated && answer.length !== items.length) ||
        answer.some((item) => !items.includes(item))
      )
        unresolved('The answer must contain every item exactly once.');
      break;
    }
  }
}
export const relativeOnly = (tolerance: unknown): boolean => {
  const value = object(tolerance);
  return !!value && value.absolute === undefined;
};

/** Validate a question mapping alone. Returns the normalized question if its shape is right. */
export function parseQuestion11(value: unknown, to: Reporter): Question | undefined {
  const data = object(value);
  if (!data) {
    report(to, 'MCF_QUESTION_YAML_INVALID', 'A question must be one YAML mapping.');
    return;
  }
  to = { ...to, objectId: typeof data.id === 'string' ? data.id : to.objectId };
  const type = data.type;
  const types = to.ctx.v12 ? QUESTION_TYPES_12 : QUESTION_TYPES_11;
  if (typeof type === 'string' && !types.includes(type)) {
    report(to, 'MCF_QUESTION_TYPE_UNSUPPORTED', `Unsupported question type "${type}".`, ['type']);
    return;
  }
  const definition = typeof type === 'string' ? definitionName(type) : 'common';
  const start = to.ctx.issues.length;
  to.ctx.v12?.questionCounts(to, data);
  const counted = to.ctx.issues.length === start;
  const faults = shapeFaults(to, 'MCF_QUESTION_FIELDS_INVALID', data, 'question', definition);
  // A wrong ID alone hides no other fault of shape from 1.2 on.
  const wrongId = faults.length > 0 && faults.every((error) => error.path.join() === 'id');
  if (faults.length && !(to.ctx.v12 && wrongId && data.id !== undefined && definition !== 'common'))
    return;
  if (!extensions(to, data.extensions)) return;
  const before = to.ctx.issues.length;
  questionRules(to, data);
  to.ctx.v12?.questionShape(to, data as unknown as Question, before, wrongId || !counted);
  if (wrongId) return;
  const text = ({ id, text, feedback }: TextItem) => ({ id, text, feedback });
  const question: Question = {
    ...(data as unknown as Question),
    options: (data.options as Option[] | undefined)?.map((option) => ({
      ...text(option),
      weight: option.weight,
    })),
    premises: (data.premises as TextItem[] | undefined)?.map(text),
    responses: (data.responses as TextItem[] | undefined)?.map(text),
    items: (data.items as TextItem[] | undefined)?.map(text),
    points: (data.points as number | undefined) ?? 1,
    required: (data.required as boolean | undefined) ?? true,
    evaluation: evaluationOf(data as unknown as Question),
  };
  if (!counted || to.ctx.issues.length !== before) to.ctx.faulty.add(question);
  return question;
}

// ------------------------------------------------------------------- rubrics, completion

function rubricRules(to: Reporter, rubrics: Rubric[] | undefined): Rubric[] | undefined {
  rubrics?.forEach((rubric, r) => {
    const own = { ...to, objectId: rubric.id };
    duplicate(own, 'MCF_ID_DUPLICATE', idsOf(rubric.criteria), 'Criterion ID', ['rubrics', r]);
    rubric.criteria.forEach((criterion, c) => {
      const where = ['rubrics', r, 'criteria', c, 'levels'];
      duplicate(own, 'MCF_ID_DUPLICATE', idsOf(criterion.levels), 'Level ID', where);
      const points = criterion.levels.map((level) => level.points);
      if (new Set(points).size !== points.length)
        report(own, 'MCF_RUBRIC_INVALID', 'Levels of one criterion need different points.', where);
    });
  });
  duplicate(to, 'MCF_ID_DUPLICATE', idsOf(rubrics), 'Rubric ID', ['rubrics']);
  return rubrics;
}
const idsOf = (list: ReadonlyArray<{ id: string }> | undefined) =>
  (list ?? []).map((item) => item.id);

function completionRules(
  to: Reporter,
  expression: CompletionExpression,
  lesson: { activities: Set<string>; questions: Set<string> },
  at: YamlPath,
  depth = 1,
): void {
  if (depth > 8) {
    report(to, 'MCF_COMPLETION_INVALID', 'Completion rules nest at most eight deep.', at);
    return;
  }
  const kind = expression.all ? 'all' : 'any';
  expression[kind]!.forEach((entry, index) => {
    const where = [...at, kind, index];
    if (!('requirement' in entry))
      return completionRules(to, entry as CompletionExpression, lesson, where, depth + 1);
    const known = entry.activity !== undefined ? lesson.activities : lesson.questions;
    const target = (entry.activity ?? entry.question)!;
    if (!known.has(target))
      report(
        to,
        'MCF_COMPLETION_REFERENCE_UNRESOLVED',
        `The completion target "${target}" does not exist in this lesson.`,
        where,
      );
  });
}

// ------------------------------------------------------------------------------ lessons

const GRAMMAR_CODES: Record<GrammarFault, string> = {
  frontmatter: 'MCF_LESSON_FRONTMATTER_INVALID',
  outside: 'MCF_LESSON_CONTENT_OUTSIDE_ACTIVITY',
  unterminated: 'MCF_ACTIVITY_UNTERMINATED',
  nested: 'MCF_ACTIVITY_NESTED',
  empty: 'MCF_SCHEMA_INVALID',
};
const FENCES_11 = new Set(['mcf-question', 'mcf-question-ref']);
const FENCES_12 = new Set([...FENCES_11, 'mcf-figure', 'mcf-steps']);
const placeholder = (info: string, id: string) =>
  `<div data-mcf-${info.replace('mcf-', '')}="${id}"></div>`;

function lessonYaml(
  to: Omit<Reporter, 'yaml'>,
  source: string,
  code: string,
  line: number,
): YamlResult {
  return parseYaml(source, to.file, to.ctx.issues, code, {
    lineOffset: line - 1,
    ...(to.ctx.v12 ? { strictScalars: true, duplicateCode: code } : {}),
  });
}

export async function parseLesson11(source: string, file: string, ctx: Context): Promise<Lesson> {
  const own = { ctx, file };
  const raw = readLesson(
    source,
    { infos: ctx.v12 ? FENCES_12 : FENCES_11 },
    (fault, message, line) =>
      void ctx.issues.push(
        diagnostic(GRAMMAR_CODES[fault], file, message, 'error', undefined, { line }),
      ),
  );
  const nothing: Lesson = { id: 'invalid', title: '', source: file, activities: [] };
  if (!raw) return nothing;
  const frontYaml = lessonYaml(own, raw.frontmatter, 'MCF_LESSON_FRONTMATTER_INVALID', 2);
  const front = object(frontYaml.value);
  const top: Reporter = { ...own, yaml: frontYaml };
  let frontValid = frontYaml.valid;
  if (frontValid) {
    frontValid = shape(
      top,
      'MCF_LESSON_FRONTMATTER_INVALID',
      frontYaml.value,
      'lesson-frontmatter',
    );
    if (frontValid) frontValid = extensions(top, front!.extensions);
  }
  const rubrics = frontValid ? rubricRules(top, front!.rubrics as Rubric[] | undefined) : undefined;
  const knownRubrics = new Set(idsOf([...ctx.rubrics, ...(rubrics ?? [])]));
  const rubricExists = (to: Reporter, rubric: unknown) => {
    if (typeof rubric === 'string' && frontValid && !knownRubrics.has(rubric))
      report(to, 'MCF_RUBRIC_REFERENCE_UNRESOLVED', `Rubric "${rubric}" does not exist.`, [
        'rubric',
      ]);
  };
  const lesson = ctx.v12?.lessonBlocks(ctx, file);
  const activities: Activity[] = [];
  const activityIds: string[] = [];
  const questions: Array<{ question: Question; to: Reporter }> = [];
  /** A question that could not be read may be the target of a reference. */
  let complete = true;

  for (const item of raw.activities) {
    const headerYaml = lessonYaml(own, item.header, 'MCF_ACTIVITY_HEADER_INVALID', item.headerLine);
    const header = object(headerYaml.value);
    const to: Reporter = { ...own, yaml: headerYaml };
    let headerValid = headerYaml.valid;
    if (headerValid) {
      if (typeof header?.id === 'string') to.objectId = header.id;
      if (typeof header?.type === 'string' && !ACTIVITY_TYPES.has(header.type)) {
        report(to, 'MCF_ACTIVITY_TYPE_UNSUPPORTED', `Unsupported activity type "${header.type}".`, [
          'type',
        ]);
        headerValid = false;
      } else
        headerValid =
          shape(to, 'MCF_ACTIVITY_HEADER_INVALID', headerYaml.value, 'activity') &&
          extensions(to, header!.extensions);
    }
    const own11: Question[] = [];
    const references: QuestionReference[] = [];
    const blocks: Block[] = [];
    const content: string[] = [];
    let readable = 0;
    let next = 0;
    const markdown = (end: number) => {
      content.push(...item.body.slice(next, end));
      const text = item.body
        .slice(next, end)
        .join('\n')
        .replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
      if (text.trim()) blocks.push({ kind: 'markdown', content: text });
    };
    for (const fence of item.fences) {
      // Before 1.2 it was not said that only backticks open an MCF fence.
      if (ctx.v12 && fence.marker === '~') continue;
      markdown(fence.start);
      next = fence.end + 1;
      const line = item.bodyLine + fence.start + 1;
      const block = readFence(own, fence, line, lesson);
      if (!block) {
        // A fence that cannot be read keeps its place, so that a reader can say so.
        content.push(...item.body.slice(fence.start, fence.end + 1));
        if (fence.info !== 'mcf-figure' && fence.info !== 'mcf-steps') complete = false;
        continue;
      }
      if (block.question) {
        own11.push(block.question);
        questions.push({ question: block.question, to: block.to });
        blocks.push({ kind: 'question', id: block.question.id });
        content.push(placeholder(fence.info, block.question.id));
      } else if (block.reference) {
        const { bank, question } = block.reference;
        references.push(block.reference);
        blocks.push({ kind: 'question_ref', bank, question });
        content.push(placeholder(fence.info, `${bank}:${question}`));
      } else if (block.block) {
        blocks.push(block.block);
        const value = block.block.kind === 'figure' ? block.block.figure : block.block.steps;
        content.push(placeholder(fence.info, value.id));
      }
      readable++;
    }
    markdown(item.body.length);
    const activityId = typeof header?.id === 'string' ? header.id : 'invalid';
    if (headerValid) {
      activityIds.push(activityId);
      activityRules(to, header!, own11.length + references.length, readable === item.fences.length);
      rubricExists(to, header!.rubric);
    } else complete = false;
    activities.push({
      ...header,
      id: activityId,
      type: header?.type as ActivityType,
      title: typeof header?.title === 'string' ? header.title : undefined,
      content: content.join('\n'),
      ...(ctx.v12 ? { blocks } : {}),
      questions: own11,
      question_references: references,
      evaluation: header?.evaluation as Activity['evaluation'],
      submission: header?.submission as Activity['submission'],
    });
  }
  for (const { question, to } of questions) rubricExists(to, question.rubric);
  duplicate(top, 'MCF_ID_DUPLICATE', activityIds, 'Activity ID');
  duplicate(
    top,
    'MCF_ID_DUPLICATE',
    [...questions.map((item) => item.question.id), ...(lesson?.checkIds ?? [])],
    'Question ID',
  );
  await lesson?.finish(questions);
  const completion = frontValid ? (front!.completion as CompletionExpression) : undefined;
  if (completion && complete)
    completionRules(
      top,
      completion,
      {
        activities: new Set(activityIds),
        questions: new Set(questions.map((item) => item.question.id)),
      },
      ['completion'],
    );
  return {
    ...front,
    id: typeof front?.id === 'string' ? front.id : 'invalid',
    title: typeof front?.title === 'string' ? front.title : '',
    description: typeof front?.description === 'string' ? front.description : undefined,
    authors: Array.isArray(front?.authors) ? (front.authors as string[]) : undefined,
    license: typeof front?.license === 'string' ? front.license : undefined,
    source: file,
    activities,
    rubrics,
    completion,
  };
}

interface FenceResult {
  to: Reporter;
  question?: Question;
  reference?: QuestionReference;
  block?: Extract<Block, { kind: 'figure' | 'steps' }>;
}
function readFence(
  own: { ctx: Context; file: string },
  fence: BodyFence,
  line: number,
  lesson: Version12.LessonBlocks | undefined,
): FenceResult | undefined {
  if (fence.info === 'mcf-figure' || fence.info === 'mcf-steps') {
    const block = lesson!.read(fence.info, fence.content, line);
    return block && { to: own, block };
  }
  const yaml = lessonYaml(own, fence.content, 'MCF_QUESTION_YAML_INVALID', line);
  if (!yaml.valid) return;
  const to: Reporter = { ...own, yaml };
  if (fence.info === 'mcf-question') {
    const question = parseQuestion11(yaml.value, to);
    return question && { to: { ...to, objectId: question.id }, question };
  }
  if (!object(yaml.value)) {
    report(to, 'MCF_QUESTION_YAML_INVALID', 'A question reference must be one YAML mapping.');
    return;
  }
  if (!shape(to, 'MCF_QUESTION_FIELDS_INVALID', yaml.value, 'question-ref')) return;
  const reference = yaml.value as QuestionReference;
  extensions(to, reference.extensions);
  return { to, reference };
}

function activityRules(to: Reporter, header: Data, available: number, complete: boolean): void {
  const submission = header.submission as Activity['submission'];
  if (
    submission?.minimum_files !== undefined &&
    submission.maximum_files !== undefined &&
    submission.minimum_files > submission.maximum_files
  )
    report(to, 'MCF_ACTIVITY_HEADER_INVALID', 'minimum_files exceeds maximum_files.', [
      'submission',
      'minimum_files',
    ]);
  if (complete && Number(header.question_pool_size ?? 0) > available)
    report(
      to,
      'MCF_QUESTION_POOL_INVALID',
      `question_pool_size exceeds the ${available} questions of the activity.`,
      ['question_pool_size'],
    );
}

// ------------------------------------------------------------------------------- assets

async function assetFiles(to: Reporter, assets: Asset[]): Promise<void> {
  duplicate(to, 'MCF_ID_DUPLICATE', idsOf(assets), 'Asset ID', ['assets']);
  for (const [index, asset] of assets.entries()) {
    const own = { ...to, objectId: asset.id };
    const where = ['assets', index];
    const list = (name: string) =>
      ((asset[name] ?? []) as Data[]).map((entry, i): [Data, YamlPath] => [entry, [name, i]]);
    const single = (name: string): Array<[Data, YamlPath]> =>
      asset[name] ? [[asset[name] as Data, [name]]] : [];
    for (const [entry, at] of [
      ...list('captions'),
      ...list('alternates'),
      ...single('transcript'),
      ...single('audio_description'),
    ])
      await packageFile(own, entry.source as string, [...where, ...at, 'source']);
    if (!(await packageFile(own, asset.source, [...where, 'source']))) continue;
    const match = /^sha(\d+)-(.+)$/.exec(String(asset.integrity ?? ''));
    if (!match) continue;
    const actual = crypto
      .createHash(`sha${match[1]}`)
      .update(await fs.readFile(path.join(to.ctx.root!, ...asset.source.split('/'))))
      .digest('base64');
    if (actual.replace(/=+$/, '') !== match[2].replace(/=+$/, ''))
      report(
        own,
        'MCF_ASSET_INTEGRITY_MISMATCH',
        `The bytes of asset "${asset.id}" do not match its integrity value.`,
        [...where, 'integrity'],
      );
  }
}

/** Check the links and media targets of rich strings that stand in `file`. */
export async function richReferences(to: Reporter, fields: string[]): Promise<void> {
  const { ctx, file } = to;
  const directory = file.split('/').slice(0, -1);
  const targets = new Set(
    fields.flatMap((text) => markdownReferences(text, !!ctx.v12)).map((r) => r.href),
  );
  for (const href of targets) {
    if (href.startsWith('asset:')) {
      if (!ctx.assets.some((asset) => asset.id === href.slice(6)))
        report(to, 'MCF_ASSET_REFERENCE_UNRESOLVED', `Unknown asset "${href.slice(6)}".`);
      continue;
    }
    if (isRemoteReference(href)) continue; // Never fetched during validation.
    if (isUnsafeReference(href)) {
      report(to, 'MCF_SECURITY_POLICY_REJECTED', `Links to "${href.slice(0, 40)}" are not safe.`);
      continue;
    }
    const target = localTarget(href);
    const resolved = resolvePackagePath(directory, target);
    if (resolved === undefined)
      report(to, pathCode(target), `The target "${href}" is not a path inside the package.`);
    else await packageFile(to, resolved);
  }
}

// ----------------------------------------------------------------------------- packages

export async function parsePackage11(
  root: string,
  yaml: YamlResult,
  ctx: Context,
  sourceType: 'directory' | 'archive',
): Promise<McfPackage | undefined> {
  const { issues } = ctx;
  const file = 'manifest.yaml';
  const to: Reporter = { ctx, file, yaml };
  const manifest = object(yaml.value)!;
  const kind = (Object.hasOwn(manifest, 'kind') ? manifest.kind : 'course') as PackageKind;
  if (!KINDS.includes(kind)) {
    report(to, 'MCF_PACKAGE_KIND_UNSUPPORTED', `Unsupported package kind "${String(kind)}".`, [
      'kind',
    ]);
    return;
  }
  const faults = new Set(
    shapeFaults(to, 'MCF_SCHEMA_INVALID', manifest, 'manifest', definitionName(kind)).map(
      (error) => error.path[0],
    ),
  );
  // Go on after a fault, so that one run shows the faults of every file; use only what is sound.
  const sound = <T>(key: string, fallback: T): T =>
    faults.has(key) ? fallback : ((manifest[key] as T) ?? fallback);
  extensions(to, sound('extensions', {}));
  ctx.root = root;
  ctx.assets = sound<Asset[]>('assets', []);
  ctx.rubrics = rubricRules(to, sound<Rubric[] | undefined>('rubrics', undefined)) ?? [];
  await assetFiles(to, ctx.assets);
  const cover = sound<string | undefined>('cover', undefined);
  if (cover) await packageFile(to, cover, ['cover']);
  await richReferences({ ctx, file }, rubricFields(ctx.rubrics));
  const base = {
    ...manifest,
    mcf: ctx.version,
    kind,
    id: String(manifest.id ?? ''),
    title: String(manifest.title ?? ''),
    language: String(manifest.language ?? ''),
    root,
    sourceType,
    diagnostics: issues,
  };
  const readLessonFile = async (from: Reporter, source: string, at: YamlPath) => {
    const text = await packageText(from, source, 'MCF_LESSON_FRONTMATTER_INVALID', at);
    if (text === undefined) return;
    const lesson = await parseLesson11(text, source, ctx);
    // The rules of 1.2 check questions, figures, and steps with the rest of each object.
    await richReferences({ ctx, file: source }, lessonFields(lesson, !!ctx.v12));
    return lesson;
  };
  const uniqueLessons = (lessons: Lesson[]) =>
    duplicate(
      to,
      'MCF_ID_DUPLICATE',
      idsOf(lessons).filter((id) => id !== 'invalid'),
      'Lesson ID',
    );

  if (kind === 'course') {
    const chapters: Chapter[] = [];
    for (const [index, { source }] of sound<Array<{ source: string }>>('chapters', []).entries()) {
      if (!(await packageFile(to, source, ['chapters', index, 'source'], true))) continue;
      const chapterFile = `${source}/chapter.yaml`;
      const text = await packageText(to, chapterFile, 'MCF_YAML_INVALID', [
        'chapters',
        index,
        'source',
      ]);
      if (text === undefined) continue;
      const chapterYaml = parseYaml(text, chapterFile, issues, 'MCF_YAML_INVALID', {
        strictScalars: !!ctx.v12,
      });
      if (!chapterYaml.valid) continue;
      const own: Reporter = { ctx, file: chapterFile, yaml: chapterYaml };
      if (!shape(own, 'MCF_SCHEMA_INVALID', chapterYaml.value, 'chapter')) continue;
      const data = chapterYaml.value as Omit<Chapter, 'lessons' | 'source'> & { lessons: string[] };
      extensions(own, data.extensions);
      const lessons: Lesson[] = [];
      for (const [i, reference] of data.lessons.entries()) {
        const lesson = await readLessonFile(own, `${source}/${reference}`, ['lessons', i]);
        if (lesson) lessons.push(lesson);
      }
      chapters.push({ ...data, source, lessons } as Chapter);
    }
    duplicate(to, 'MCF_ID_DUPLICATE', idsOf(chapters), 'Chapter ID', ['chapters']);
    uniqueLessons(chapters.flatMap((chapter) => chapter.lessons));
    return { ...base, kind, chapters };
  }
  if (kind === 'module') {
    const lessons: Lesson[] = [];
    for (const [index, { source }] of sound<Array<{ source: string }>>('lessons', []).entries()) {
      const lesson = await readLessonFile(to, source, ['lessons', index, 'source']);
      if (lesson) lessons.push(lesson);
    }
    uniqueLessons(lessons);
    return { ...base, kind, lessons };
  }
  if (kind === 'lesson') {
    const entry = sound('entry', '');
    const lesson = entry ? await readLessonFile(to, entry, ['entry']) : undefined;
    return {
      ...base,
      kind,
      entry,
      lesson: lesson ?? { id: 'invalid', title: '', source: entry, activities: [] },
    };
  }
  if (kind === 'question_bank') {
    const entry = sound('entry', '');
    const bank: QuestionBankPackage = { ...base, kind, entry, questions: [] };
    const text = entry && (await packageText(to, entry, 'MCF_YAML_INVALID', ['entry']));
    if (!text) return bank;
    const bankYaml = parseYaml(text, entry, issues, 'MCF_YAML_INVALID', {
      strictScalars: !!ctx.v12,
    });
    if (!bankYaml.valid) return bank;
    const own: Reporter = { ctx, file: entry, yaml: bankYaml };
    const data = object(bankYaml.value);
    // The questions are validated one by one, with the codes of questions.
    const header = data && {
      ...data,
      ...(Array.isArray(data.questions) ? { questions: data.questions.slice(0, 1) } : {}),
    };
    const headerErrors = validateSchema(schemasOf(ctx), 'question-bank', header ?? bankYaml.value);
    for (const error of headerErrors)
      if (error.path[0] !== 'questions' || error.path.length === 1)
        report(
          own,
          schemaCode(error, 'MCF_SCHEMA_INVALID', at(data, error.path)),
          `${field(error.path)}: ${error.message}`,
          error.path,
        );
    if (!data || !Array.isArray(data.questions)) return bank;
    extensions(own, object(data.extensions));
    for (const [index, value] of data.questions.entries()) {
      const question = parseQuestion11(value, { ...own, at: ['questions', index] });
      if (!question) continue;
      await ctx.v12?.bankQuestion(
        { ...own, at: ['questions', index], objectId: question.id },
        question,
      );
      bank.questions.push(question);
    }
    const {
      id,
      title,
      description,
      extensions: ext,
    } = data as Data & { id: string; title: string };
    bank.bank = {
      id,
      title,
      ...(description === undefined ? {} : { description: description as string }),
      ...(ext === undefined ? {} : { extensions: ext as ExtensionMap }),
    };
    duplicate(own, 'MCF_ID_DUPLICATE', idsOf(bank.questions), 'Question ID', ['questions']);
    if (!ctx.v12)
      await richReferences({ ctx, file: entry }, bank.questions.flatMap(questionFields));
    return bank;
  }
  return { ...base, kind };
}
