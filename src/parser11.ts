import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseLanguage } from 'bcp-47';
import type {
  Activity,
  Asset,
  Chapter,
  CompletionExpression,
  Diagnostic,
  ExtensionMap,
  Lesson,
  McfPackage,
  Option,
  PackageKind,
  Question,
  QuestionReference,
  Rubric,
  TextItem,
} from './model.js';
import { validPackagePath } from './package-reader.js';
import { markdownReferences } from './references.js';
import { diagnostic, object, parseMcfYaml, type Data } from './yaml-profile.js';

const ID = /^[a-z][a-z0-9._-]*$/;
const EXTENSION = /^[a-z0-9-]+(?:\.[a-z0-9-]+){2,}$/;
const KINDS = new Set<PackageKind>([
  'course',
  'module',
  'lesson',
  'question_bank',
  'asset_collection',
]);
const OBJECTIVE = new Set([
  'multiple_choice',
  'multiple_select',
  'true_false',
  'numeric',
  'short_answer',
  'matching',
  'ordering',
]);
const QUESTION_TYPES = new Set([...OBJECTIVE, 'essay', 'open_response']);
const ACTIVITY_TYPES = new Set(['notes', 'practice', 'assessment', 'assignment']);
const COMMON_METADATA = [
  'description',
  'authors',
  'license',
  'subjects',
  'keywords',
  'level',
  'estimated_duration',
  'prerequisites',
  'learning_outcomes',
];

function add(
  issues: Diagnostic[],
  code: string,
  file: string,
  message: string,
  object_id?: string,
) {
  issues.push(diagnostic(code, file, message, 'error', object_id));
}
function unknown(data: Data, allowed: string[], issues: Diagnostic[], code: string, file: string) {
  const set = new Set(allowed);
  for (const key of Object.keys(data))
    if (!set.has(key)) add(issues, code, file, `Unknown core field "${key}".`);
}
function record(value: unknown, issues: Diagnostic[], code: string, file: string): Data {
  const result = object(value);
  if (!result) add(issues, code, file, 'Expected a YAML mapping.');
  return result ?? {};
}
function string(data: Data, key: string, issues: Diagnostic[], code: string, file: string) {
  const value = data[key];
  if (typeof value === 'string' && value.length) return value;
  add(issues, code, file, `"${key}" must be a non-empty string.`);
  return '';
}
function id(value: unknown, issues: Diagnostic[], file: string, objectId?: string): string {
  if (typeof value !== 'string' || !ID.test(value)) {
    add(issues, 'MCF_ID_INVALID', file, `Invalid identifier "${String(value)}".`, objectId);
    return typeof value === 'string' ? value : 'invalid';
  }
  return value;
}
function language(value: unknown, issues: Diagnostic[], file: string): string {
  if (typeof value !== 'string') {
    add(issues, 'MCF_LANGUAGE_INVALID', file, 'Language must be a BCP 47 string.');
    return '';
  }
  let failed = false;
  const parsed = parseLanguage(value, { normalize: false, warning: () => void (failed = true) });
  if (
    failed ||
    (!parsed.language && !parsed.irregular && !parsed.regular && !parsed.privateuse.length)
  )
    add(issues, 'MCF_LANGUAGE_INVALID', file, `Invalid BCP 47 language tag "${value}".`);
  return value;
}
function duplicate(values: string[], issues: Diagnostic[], file: string, label: string) {
  if (new Set(values).size !== values.length)
    add(issues, 'MCF_ID_DUPLICATE', file, `${label} identifiers must be unique.`);
}
function extensions(
  value: unknown,
  issues: Diagnostic[],
  file: string,
  supported: Set<string>,
): ExtensionMap | undefined {
  if (value === undefined) return;
  const map = record(value, issues, 'MCF_SCHEMA_INVALID', file);
  for (const [name, raw] of Object.entries(map)) {
    if (!EXTENSION.test(name))
      add(issues, 'MCF_EXTENSION_NAME_INVALID', file, `Invalid extension namespace "${name}".`);
    const entry = object(raw);
    if (!entry || typeof entry.required !== 'boolean' || !('data' in entry))
      add(
        issues,
        'MCF_SCHEMA_INVALID',
        file,
        `Extension "${name}" requires boolean required and data.`,
      );
    else if (!supported.has(name))
      issues.push(
        diagnostic(
          entry.required
            ? 'MCF_EXTENSION_REQUIRED_UNSUPPORTED'
            : 'MCF_EXTENSION_OPTIONAL_UNSUPPORTED',
          file,
          `${entry.required ? 'Required' : 'Optional'} extension "${name}" is not supported.`,
          entry.required ? 'error' : 'info',
        ),
      );
  }
  return map as ExtensionMap;
}
async function readYaml(root: string, relative: string, issues: Diagnostic[]) {
  try {
    return parseMcfYaml(await fs.readFile(path.join(root, relative), 'utf8'), relative, issues);
  } catch {
    add(issues, 'MCF_FILE_MISSING', relative, 'Referenced file does not exist.');
    return {};
  }
}
async function safeFile(
  root: string,
  relative: unknown,
  file: string,
  issues: Diagnostic[],
  requireFile = true,
): Promise<string | undefined> {
  if (typeof relative !== 'string' || !validPackagePath(relative)) {
    add(
      issues,
      typeof relative === 'string' && relative.split('/').includes('..')
        ? 'MCF_PATH_TRAVERSAL'
        : 'MCF_PATH_INVALID',
      file,
      `Invalid package path "${String(relative)}".`,
    );
    return;
  }
  const absolute = path.join(root, ...relative.split('/'));
  try {
    const stat = await fs.stat(absolute);
    const [realRoot, real] = await Promise.all([fs.realpath(root), fs.realpath(absolute)]);
    const outside = path.relative(realRoot, real);
    if (outside.startsWith('..') || path.isAbsolute(outside)) {
      add(issues, 'MCF_PATH_TRAVERSAL', file, `Path escapes package root: ${relative}`);
      return;
    }
    if (requireFile ? !stat.isFile() : !stat.isDirectory()) throw new Error();
  } catch {
    add(
      issues,
      'MCF_FILE_MISSING',
      file,
      `Referenced ${requireFile ? 'file' : 'directory'} does not exist: ${relative}`,
    );
    return;
  }
  return absolute;
}

function textItems(
  raw: unknown,
  issues: Diagnostic[],
  file: string,
  questionId: string,
): TextItem[] | undefined {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.length < 2) {
    add(
      issues,
      'MCF_QUESTION_FIELDS_INVALID',
      file,
      'Question item lists require at least two entries.',
      questionId,
    );
    return [];
  }
  const items = raw.map((value) => {
    const item = record(value, issues, 'MCF_QUESTION_FIELDS_INVALID', file);
    unknown(item, ['id', 'text', 'feedback'], issues, 'MCF_QUESTION_FIELDS_INVALID', file);
    return {
      id: id(item.id, issues, file, questionId),
      text: string(item, 'text', issues, 'MCF_QUESTION_FIELDS_INVALID', file),
      feedback: typeof item.feedback === 'string' ? item.feedback : undefined,
    };
  });
  const ids = items.map((item) => item.id);
  if (new Set(ids).size !== ids.length)
    add(issues, 'MCF_QUESTION_DUPLICATE_ITEM_ID', file, 'Question item IDs repeat.', questionId);
  return items;
}

export function parseQuestion11(
  value: unknown,
  file: string,
  issues: Diagnostic[],
  supportedExtensions = new Set<string>(),
): Question | undefined {
  const data = record(value, issues, 'MCF_QUESTION_FIELDS_INVALID', file);
  const questionId = id(data.id, issues, file);
  const type = typeof data.type === 'string' ? data.type : '';
  if (!QUESTION_TYPES.has(type)) {
    add(
      issues,
      'MCF_QUESTION_TYPE_UNSUPPORTED',
      file,
      `Unsupported question type "${type}".`,
      questionId,
    );
    return;
  }
  unknown(
    data,
    [
      'id',
      'type',
      'prompt',
      'hint',
      'explanation',
      'points',
      'required',
      'evaluation',
      'learning_outcomes',
      'extensions',
      'options',
      'answer',
      'answers',
      'tolerance',
      'unit',
      'normalization',
      'scoring',
      'minimum_words',
      'minimum_sentences',
      'keywords',
      'minimum_keywords',
      'rubric',
      'premises',
      'responses',
      'reuse_responses',
      'items',
    ],
    issues,
    'MCF_QUESTION_FIELDS_INVALID',
    file,
  );
  const prompt = string(data, 'prompt', issues, 'MCF_QUESTION_FIELDS_INVALID', file);
  const options = Array.isArray(data.options)
    ? data.options.map((raw): Option => {
        const option = record(raw, issues, 'MCF_QUESTION_FIELDS_INVALID', file);
        unknown(
          option,
          ['id', 'text', 'feedback', 'weight'],
          issues,
          'MCF_QUESTION_FIELDS_INVALID',
          file,
        );
        return {
          id: id(option.id, issues, file, questionId),
          text: string(option, 'text', issues, 'MCF_QUESTION_FIELDS_INVALID', file),
          feedback: typeof option.feedback === 'string' ? option.feedback : undefined,
          weight: typeof option.weight === 'number' ? option.weight : undefined,
        };
      })
    : undefined;
  if (options && new Set(options.map((item) => item.id)).size !== options.length)
    add(issues, 'MCF_QUESTION_DUPLICATE_OPTION_ID', file, 'Option IDs repeat.', questionId);
  const premises = textItems(data.premises, issues, file, questionId);
  const responses = textItems(data.responses, issues, file, questionId);
  const items = textItems(data.items, issues, file, questionId);
  const points = data.points === undefined ? 1 : data.points;
  const required = data.required === undefined ? true : data.required;
  if (typeof points !== 'number' || !Number.isFinite(points) || points < 0)
    add(
      issues,
      'MCF_QUESTION_FIELDS_INVALID',
      file,
      'points must be a non-negative number.',
      questionId,
    );
  if (typeof required !== 'boolean')
    add(issues, 'MCF_QUESTION_FIELDS_INVALID', file, 'required must be boolean.', questionId);
  const completionFields = ['minimum_words', 'minimum_sentences', 'keywords', 'minimum_keywords'];
  const hasCompletion = completionFields.some((key) => data[key] !== undefined);
  let evaluation = data.evaluation as Question['evaluation'];
  if (!evaluation)
    evaluation = OBJECTIVE.has(type)
      ? 'automatic'
      : type === 'essay'
        ? 'manual'
        : hasCompletion
          ? 'completion'
          : 'ungraded';
  if (
    (OBJECTIVE.has(type) && evaluation !== 'automatic') ||
    (type === 'essay' && !['manual', 'completion'].includes(evaluation)) ||
    (type === 'essay' && data.rubric !== undefined && evaluation !== 'manual') ||
    (type === 'open_response' && evaluation !== (hasCompletion ? 'completion' : 'ungraded'))
  )
    add(
      issues,
      'MCF_QUESTION_FIELDS_INVALID',
      file,
      `Invalid evaluation "${evaluation}" for ${type}.`,
      questionId,
    );
  if (type === 'multiple_choice' || type === 'multiple_select') {
    if (!options || options.length < 2)
      add(
        issues,
        'MCF_QUESTION_FIELDS_INVALID',
        file,
        'Choice questions require at least two options.',
        questionId,
      );
    const optionIds = options?.map((item) => item.id) ?? [];
    const answers = type === 'multiple_select' ? data.answer : [data.answer];
    if (
      !Array.isArray(answers) ||
      !answers.length ||
      answers.some((answer) => !optionIds.includes(String(answer)))
    )
      add(
        issues,
        'MCF_QUESTION_ANSWER_REFERENCE_INVALID',
        file,
        'Answer refers to a missing option.',
        questionId,
      );
    if (type === 'multiple_choice' && options?.some((option) => option.weight !== undefined)) {
      if (
        options.some((option) => option.weight === undefined) ||
        options.some((option) => option.weight! < 0 || option.weight! > 1)
      )
        add(
          issues,
          'MCF_QUESTION_FIELDS_INVALID',
          file,
          'Weighted choices require a 0..1 weight on every option.',
          questionId,
        );
      if (options.find((option) => option.id === data.answer)?.weight !== 1)
        add(
          issues,
          'MCF_QUESTION_FIELDS_INVALID',
          file,
          'The answer option must have weight 1.',
          questionId,
        );
    }
    if (type === 'multiple_select' && options?.some((option) => option.weight !== undefined))
      add(
        issues,
        'MCF_QUESTION_FIELDS_INVALID',
        file,
        'multiple_select forbids option weights.',
        questionId,
      );
  } else if (data.options !== undefined)
    add(issues, 'MCF_QUESTION_FIELDS_INVALID', file, `${type} forbids options.`, questionId);
  if (type === 'true_false' && typeof data.answer !== 'boolean')
    add(
      issues,
      'MCF_QUESTION_FIELDS_INVALID',
      file,
      'true_false requires a boolean answer.',
      questionId,
    );
  if (type === 'numeric') {
    if (typeof data.answer !== 'number' || !Number.isFinite(data.answer))
      add(
        issues,
        'MCF_QUESTION_FIELDS_INVALID',
        file,
        'numeric requires a finite numeric answer.',
        questionId,
      );
    const tolerance = object(data.tolerance);
    if (
      data.tolerance !== undefined &&
      !(
        (typeof data.tolerance === 'number' &&
          Number.isFinite(data.tolerance) &&
          data.tolerance >= 0) ||
        (tolerance &&
          Object.keys(tolerance).length > 0 &&
          Object.keys(tolerance).every((key) => ['absolute', 'relative'].includes(key)) &&
          (tolerance.absolute === undefined ||
            (typeof tolerance.absolute === 'number' && tolerance.absolute >= 0)) &&
          (tolerance.relative === undefined ||
            (typeof tolerance.relative === 'number' && tolerance.relative > 0)))
      )
    )
      add(issues, 'MCF_QUESTION_FIELDS_INVALID', file, 'Invalid numeric tolerance.', questionId);
    if (tolerance?.relative !== undefined && data.answer === 0 && tolerance.absolute === undefined)
      add(
        issues,
        'MCF_QUESTION_FIELDS_INVALID',
        file,
        'A zero answer cannot use relative tolerance alone.',
        questionId,
      );
  }
  if (type === 'short_answer') {
    const one = typeof data.answer === 'string';
    const many =
      Array.isArray(data.answers) &&
      data.answers.length > 0 &&
      data.answers.every((item) => typeof item === 'string' && item.length);
    if (one === many)
      add(
        issues,
        'MCF_QUESTION_FIELDS_INVALID',
        file,
        'short_answer requires exactly one of answer or answers.',
        questionId,
      );
    const normalization = object(data.normalization);
    if (
      data.normalization !== undefined &&
      (!normalization ||
        Object.keys(normalization).some(
          (key) => !['trim', 'case_sensitive', 'collapse_whitespace', 'unicode'].includes(key),
        ) ||
        ['trim', 'case_sensitive', 'collapse_whitespace'].some(
          (key) => normalization[key] !== undefined && typeof normalization[key] !== 'boolean',
        ) ||
        (normalization.unicode !== undefined &&
          !['NFC', 'NFD', 'NFKC', 'NFKD', 'none'].includes(String(normalization.unicode))))
    )
      add(
        issues,
        'MCF_QUESTION_FIELDS_INVALID',
        file,
        'Invalid short-answer normalization.',
        questionId,
      );
  }
  if (['essay', 'open_response'].includes(type) && data.answer !== undefined)
    add(
      issues,
      'MCF_QUESTION_FIELDS_INVALID',
      file,
      `${type} forbids an objective answer.`,
      questionId,
    );
  if (type === 'open_response' && data.rubric !== undefined)
    add(issues, 'MCF_QUESTION_FIELDS_INVALID', file, 'open_response forbids rubrics.', questionId);
  for (const key of ['minimum_words', 'minimum_sentences', 'minimum_keywords'])
    if (data[key] !== undefined && (!Number.isInteger(data[key]) || Number(data[key]) < 1))
      add(
        issues,
        'MCF_QUESTION_FIELDS_INVALID',
        file,
        `${key} must be a positive integer.`,
        questionId,
      );
  if (data.minimum_keywords !== undefined && !Array.isArray(data.keywords))
    add(
      issues,
      'MCF_QUESTION_FIELDS_INVALID',
      file,
      'minimum_keywords requires keywords.',
      questionId,
    );
  if (type === 'matching') {
    const answer = object(data.answer);
    const premiseIds = premises?.map((item) => item.id) ?? [];
    const responseIds = responses?.map((item) => item.id) ?? [];
    if (
      !answer ||
      Object.keys(answer).length !== premiseIds.length ||
      premiseIds.some((key) => !responseIds.includes(String(answer[key])))
    )
      add(
        issues,
        'MCF_QUESTION_ANSWER_REFERENCE_INVALID',
        file,
        'Matching answer must map every premise to a response.',
        questionId,
      );
    if (
      data.reuse_responses !== true &&
      answer &&
      new Set(Object.values(answer)).size !== Object.values(answer).length
    )
      add(
        issues,
        'MCF_QUESTION_FIELDS_INVALID',
        file,
        'Matching responses cannot be reused.',
        questionId,
      );
  }
  if (type === 'ordering') {
    const itemIds = items?.map((item) => item.id) ?? [];
    if (
      !Array.isArray(data.answer) ||
      data.answer.length !== itemIds.length ||
      data.answer.some((entry) => !itemIds.includes(String(entry)))
    )
      add(
        issues,
        'MCF_QUESTION_ANSWER_REFERENCE_INVALID',
        file,
        'Ordering answer must contain every item exactly once.',
        questionId,
      );
  }
  return {
    ...(data as Omit<Question, 'id' | 'type' | 'prompt' | 'points' | 'required'>),
    id: questionId,
    type: type as Question['type'],
    prompt,
    options,
    premises,
    responses,
    items,
    points: typeof points === 'number' ? points : 1,
    required: typeof required === 'boolean' ? required : true,
    evaluation,
    extensions: extensions(data.extensions, issues, file, supportedExtensions),
  };
}

function parseRubrics(raw: unknown, file: string, issues: Diagnostic[]): Rubric[] | undefined {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) {
    add(issues, 'MCF_RUBRIC_INVALID', file, 'rubrics must be a list.');
    return [];
  }
  const rubrics = raw.map((value) => {
    const rubric = record(value, issues, 'MCF_RUBRIC_INVALID', file);
    unknown(
      rubric,
      ['id', 'title', 'description', 'criteria', 'extensions'],
      issues,
      'MCF_RUBRIC_INVALID',
      file,
    );
    const criteria = Array.isArray(rubric.criteria)
      ? rubric.criteria.map((value) => {
          const criterion = record(value, issues, 'MCF_RUBRIC_INVALID', file);
          unknown(
            criterion,
            ['id', 'description', 'levels', 'extensions'],
            issues,
            'MCF_RUBRIC_INVALID',
            file,
          );
          const levels = Array.isArray(criterion.levels)
            ? criterion.levels.map((value) => {
                const level = record(value, issues, 'MCF_RUBRIC_INVALID', file);
                unknown(
                  level,
                  ['id', 'description', 'points', 'extensions'],
                  issues,
                  'MCF_RUBRIC_INVALID',
                  file,
                );
                return {
                  id: id(level.id, issues, file),
                  description: string(level, 'description', issues, 'MCF_RUBRIC_INVALID', file),
                  points: typeof level.points === 'number' ? level.points : -1,
                };
              })
            : [];
          if (
            levels.length < 2 ||
            new Set(levels.map((level) => level.points)).size !== levels.length ||
            levels.some((level) => level.points < 0)
          )
            add(
              issues,
              'MCF_RUBRIC_INVALID',
              file,
              'Rubric criteria require at least two levels with unique non-negative points.',
            );
          duplicate(
            levels.map((level) => level.id),
            issues,
            file,
            'Rubric level',
          );
          return {
            id: id(criterion.id, issues, file),
            description: string(criterion, 'description', issues, 'MCF_RUBRIC_INVALID', file),
            levels,
          };
        })
      : [];
    if (!criteria.length) add(issues, 'MCF_RUBRIC_INVALID', file, 'A rubric requires criteria.');
    duplicate(
      criteria.map((criterion) => criterion.id),
      issues,
      file,
      'Rubric criterion',
    );
    return {
      id: id(rubric.id, issues, file),
      title: string(rubric, 'title', issues, 'MCF_RUBRIC_INVALID', file),
      description: typeof rubric.description === 'string' ? rubric.description : undefined,
      criteria,
    };
  });
  duplicate(
    rubrics.map((rubric) => rubric.id),
    issues,
    file,
    'Rubric',
  );
  return rubrics;
}

function validateCompletion(
  expression: unknown,
  activities: Activity[],
  file: string,
  issues: Diagnostic[],
  depth = 1,
): expression is CompletionExpression {
  const value = object(expression);
  if (
    !value ||
    depth > 8 ||
    Number('all' in (value ?? {})) + Number('any' in (value ?? {})) !== 1
  ) {
    add(
      issues,
      'MCF_COMPLETION_INVALID',
      file,
      'Completion expressions require exactly one non-empty all or any list, with depth at most eight.',
    );
    return false;
  }
  const list = value.all ?? value.any;
  if (!Array.isArray(list) || !list.length) {
    add(issues, 'MCF_COMPLETION_INVALID', file, 'Completion lists must be non-empty.');
    return false;
  }
  const activityIds = new Set(activities.map((activity) => activity.id));
  const questionIds = new Set(
    activities.flatMap((activity) => activity.questions.map((question) => question.id)),
  );
  for (const item of list) {
    const condition = object(item);
    if (condition && ('all' in condition || 'any' in condition))
      validateCompletion(item, activities, file, issues, depth + 1);
    else if (
      !condition ||
      (typeof condition.activity === 'string' && !activityIds.has(condition.activity)) ||
      (typeof condition.question === 'string' && !questionIds.has(condition.question)) ||
      Number('activity' in (condition ?? {})) + Number('question' in (condition ?? {})) !== 1
    )
      add(
        issues,
        'MCF_COMPLETION_REFERENCE_UNRESOLVED',
        file,
        'Completion target does not resolve within the lesson.',
      );
  }
  return true;
}

function codeFence(line: string): { marker: '`' | '~'; length: number; info: string } | undefined {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})([^`]*)$/);
  return match
    ? { marker: match[1][0] as '`' | '~', length: match[1].length, info: match[2].trim() }
    : undefined;
}

export function parseLesson11(
  source: string,
  file: string,
  issues: Diagnostic[],
  packageRubrics: Rubric[] = [],
  supportedExtensions = new Set<string>(),
): Lesson {
  if (source.includes('\r') && !source.includes('\r\n'))
    add(issues, 'MCF_LESSON_FRONTMATTER_INVALID', file, 'Lone CR line endings are invalid.');
  source = source.replace(/\r\n/g, '\n');
  const lines = source.split('\n');
  if (lines[0] !== '---') {
    add(
      issues,
      'MCF_LESSON_FRONTMATTER_INVALID',
      file,
      'Lesson must begin with exact --- frontmatter.',
    );
    return { id: 'invalid', title: '', source: file, activities: [] };
  }
  const endFront = lines.indexOf('---', 1);
  if (endFront < 0) {
    add(issues, 'MCF_LESSON_FRONTMATTER_INVALID', file, 'Unterminated lesson frontmatter.');
    return { id: 'invalid', title: '', source: file, activities: [] };
  }
  const front = record(
    parseMcfYaml(
      lines.slice(1, endFront).join('\n'),
      file,
      issues,
      'MCF_LESSON_FRONTMATTER_INVALID',
    ),
    issues,
    'MCF_LESSON_FRONTMATTER_INVALID',
    file,
  );
  const activities: Activity[] = [];
  let cursor = endFront + 1;
  const outside = (line: string) => line.trim() && !line.trim().startsWith('<!--');
  while (cursor < lines.length) {
    if (!lines[cursor].trim()) {
      cursor++;
      continue;
    }
    if (lines[cursor].trim().startsWith('<!--')) {
      while (cursor < lines.length && !lines[cursor].includes('-->')) cursor++;
      cursor++;
      continue;
    }
    if (lines[cursor] !== ':::mcf-activity') {
      add(
        issues,
        'MCF_LESSON_CONTENT_OUTSIDE_ACTIVITY',
        file,
        `Content outside activity at line ${cursor + 1}.`,
      );
      cursor++;
      continue;
    }
    const headerStart = ++cursor;
    while (cursor < lines.length && lines[cursor] !== ':::') cursor++;
    if (cursor >= lines.length) {
      add(issues, 'MCF_ACTIVITY_UNTERMINATED', file, 'Unterminated activity header.');
      break;
    }
    const header = record(
      parseMcfYaml(
        lines.slice(headerStart, cursor).join('\n'),
        file,
        issues,
        'MCF_ACTIVITY_HEADER_INVALID',
      ),
      issues,
      'MCF_ACTIVITY_HEADER_INVALID',
      file,
    );
    unknown(
      header,
      [
        'type',
        'id',
        'title',
        ...COMMON_METADATA.filter(
          (key) =>
            key !== 'authors' && key !== 'license' && key !== 'level' && key !== 'prerequisites',
        ),
        'passing_score',
        'randomize',
        'question_pool_size',
        'evaluation',
        'submission',
        'rubric',
        'extensions',
      ],
      issues,
      'MCF_ACTIVITY_HEADER_INVALID',
      file,
    );
    const bodyStart = ++cursor;
    let fence: { marker: '`' | '~'; length: number } | undefined;
    while (cursor < lines.length) {
      const foundFence = codeFence(lines[cursor]);
      if (foundFence) {
        if (!fence) fence = foundFence;
        else if (foundFence.marker === fence.marker && foundFence.length >= fence.length)
          fence = undefined;
      }
      if (!fence && lines[cursor] === ':::mcf-activity') {
        add(issues, 'MCF_ACTIVITY_NESTED', file, 'Activities cannot nest.');
      }
      if (!fence && lines[cursor] === ':::mcf-end') break;
      cursor++;
    }
    if (cursor >= lines.length) {
      add(issues, 'MCF_ACTIVITY_UNTERMINATED', file, 'Unterminated activity.');
      break;
    }
    let body = lines.slice(bodyStart, cursor).join('\n');
    cursor++;
    const activityId = id(header.id, issues, file);
    const type = typeof header.type === 'string' ? header.type : '';
    if (!ACTIVITY_TYPES.has(type))
      add(
        issues,
        'MCF_ACTIVITY_TYPE_UNSUPPORTED',
        file,
        `Unsupported activity type "${type}".`,
        activityId,
      );
    const questions: Question[] = [];
    const references: QuestionReference[] = [];
    const bodyLines = body.split('\n');
    for (let index = 0; index < bodyLines.length; index++) {
      const open = codeFence(bodyLines[index]);
      if (!open || !['mcf-question', 'mcf-question-ref'].includes(open.info)) continue;
      let close = index + 1;
      while (
        close < bodyLines.length &&
        !new RegExp(`^ {0,3}${open.marker === '`' ? '`' : '~'}{${open.length},}\\s*$`).test(
          bodyLines[close],
        )
      )
        close++;
      if (close >= bodyLines.length) {
        add(issues, 'MCF_QUESTION_YAML_INVALID', file, `Unterminated ${open.info} fence.`);
        continue;
      }
      const raw = bodyLines.slice(index + 1, close).join('\n');
      const parsed = parseMcfYaml(raw, file, issues, 'MCF_QUESTION_YAML_INVALID');
      if (open.info === 'mcf-question') {
        const question = parseQuestion11(parsed, file, issues, supportedExtensions);
        if (question) {
          questions.push(question);
          bodyLines.splice(
            index,
            close - index + 1,
            `<div data-mcf-question="${question.id}"></div>`,
          );
        }
      } else {
        const ref = record(parsed, issues, 'MCF_QUESTION_FIELDS_INVALID', file);
        if (typeof ref.bank !== 'string' || typeof ref.question !== 'string')
          add(
            issues,
            'MCF_QUESTION_FIELDS_INVALID',
            file,
            'Question references require bank and question.',
          );
        else {
          references.push({
            bank: id(ref.bank, issues, file),
            question: id(ref.question, issues, file),
          });
          bodyLines.splice(
            index,
            close - index + 1,
            `<div data-mcf-question-ref="${ref.bank}:${ref.question}"></div>`,
          );
        }
      }
    }
    body = bodyLines.join('\n');
    const evaluation = header.evaluation as Activity['evaluation'];
    const allowed =
      type === 'notes'
        ? ['ungraded']
        : type === 'practice'
          ? ['automatic', 'manual', 'completion', 'ungraded']
          : type === 'assessment'
            ? ['automatic', 'manual', 'completion']
            : ['manual', 'completion', 'ungraded'];
    if (evaluation && !allowed.includes(evaluation))
      add(
        issues,
        'MCF_ACTIVITY_HEADER_INVALID',
        file,
        `Invalid evaluation "${evaluation}" for ${type}.`,
        activityId,
      );
    if (
      header.passing_score !== undefined &&
      (type !== 'assessment' ||
        typeof header.passing_score !== 'number' ||
        header.passing_score < 0 ||
        header.passing_score > 1)
    )
      add(
        issues,
        'MCF_ACTIVITY_HEADER_INVALID',
        file,
        'passing_score is valid only for assessment and must be 0..1.',
        activityId,
      );
    if (
      (header.randomize !== undefined || header.question_pool_size !== undefined) &&
      !['practice', 'assessment'].includes(type)
    )
      add(
        issues,
        'MCF_ACTIVITY_HEADER_INVALID',
        file,
        'Question pooling is valid only for practice and assessment.',
        activityId,
      );
    if (header.randomize !== undefined && typeof header.randomize !== 'boolean')
      add(issues, 'MCF_ACTIVITY_HEADER_INVALID', file, 'randomize must be boolean.', activityId);
    if (
      header.question_pool_size !== undefined &&
      (!Number.isInteger(header.question_pool_size) || Number(header.question_pool_size) < 1)
    )
      add(
        issues,
        'MCF_ACTIVITY_HEADER_INVALID',
        file,
        'question_pool_size must be a positive integer.',
        activityId,
      );
    if (type === 'assignment' && !object(header.submission))
      add(
        issues,
        'MCF_ACTIVITY_HEADER_INVALID',
        file,
        'Assignment requires submission.',
        activityId,
      );
    if (type !== 'assignment' && (header.submission !== undefined || header.rubric !== undefined))
      add(
        issues,
        'MCF_ACTIVITY_HEADER_INVALID',
        file,
        `${type} forbids submission and activity rubric.`,
        activityId,
      );
    const submission = object(header.submission) as Activity['submission'];
    if (submission && (!Array.isArray(submission.modes) || !submission.modes.length))
      add(
        issues,
        'MCF_ACTIVITY_HEADER_INVALID',
        file,
        'Submission requires one or more modes.',
        activityId,
      );
    if (
      submission?.minimum_files !== undefined &&
      submission.maximum_files !== undefined &&
      submission.minimum_files > submission.maximum_files
    )
      add(
        issues,
        'MCF_ACTIVITY_HEADER_INVALID',
        file,
        'minimum_files exceeds maximum_files.',
        activityId,
      );
    if (
      typeof header.question_pool_size === 'number' &&
      header.question_pool_size > questions.length + references.length
    )
      add(
        issues,
        'MCF_QUESTION_POOL_INVALID',
        file,
        'question_pool_size exceeds available questions.',
        activityId,
      );
    activities.push({
      ...header,
      id: activityId,
      type: type as Activity['type'],
      title: typeof header.title === 'string' ? header.title : undefined,
      content: body,
      questions,
      question_references: references,
      evaluation,
      submission,
      extensions: extensions(header.extensions, issues, file, supportedExtensions),
    });
  }
  if (lines.slice(cursor).some(outside))
    add(
      issues,
      'MCF_LESSON_CONTENT_OUTSIDE_ACTIVITY',
      file,
      'Content occurs after the final activity.',
    );
  if (!activities.length)
    add(issues, 'MCF_SCHEMA_INVALID', file, 'Lesson requires at least one activity.');
  duplicate(
    activities.map((activity) => activity.id),
    issues,
    file,
    'Activity',
  );
  duplicate(
    activities.flatMap((activity) => activity.questions.map((question) => question.id)),
    issues,
    file,
    'Question',
  );
  const rubrics = parseRubrics(front.rubrics, file, issues);
  unknown(
    front,
    ['id', 'title', ...COMMON_METADATA, 'rubrics', 'completion', 'relationships', 'extensions'],
    issues,
    'MCF_LESSON_FRONTMATTER_INVALID',
    file,
  );
  const knownRubrics = new Set(
    [...(packageRubrics ?? []), ...(rubrics ?? [])].map((rubric) => rubric.id),
  );
  for (const activity of activities) {
    if (activity.rubric && !knownRubrics.has(activity.rubric))
      add(
        issues,
        'MCF_RUBRIC_REFERENCE_UNRESOLVED',
        file,
        `Rubric "${activity.rubric}" does not resolve.`,
        activity.id,
      );
    for (const question of activity.questions)
      if (question.rubric && !knownRubrics.has(question.rubric))
        add(
          issues,
          'MCF_RUBRIC_REFERENCE_UNRESOLVED',
          file,
          `Rubric "${question.rubric}" does not resolve.`,
          question.id,
        );
  }
  if (front.completion) validateCompletion(front.completion, activities, file, issues);
  return {
    ...front,
    id: id(front.id, issues, file),
    title: string(front, 'title', issues, 'MCF_LESSON_FRONTMATTER_INVALID', file),
    description: typeof front.description === 'string' ? front.description : undefined,
    authors: Array.isArray(front.authors) ? (front.authors as string[]) : undefined,
    license: typeof front.license === 'string' ? front.license : undefined,
    source: file,
    activities,
    rubrics,
    completion: front.completion as CompletionExpression | undefined,
    extensions: extensions(front.extensions, issues, file, supportedExtensions),
  };
}

function assets(raw: unknown, file: string, issues: Diagnostic[]): Asset[] | undefined {
  if (raw === undefined) return;
  if (!Array.isArray(raw) || !raw.length) {
    add(issues, 'MCF_SCHEMA_INVALID', file, 'assets must be a non-empty list.');
    return [];
  }
  const result = raw.map((value) => {
    const item = record(value, issues, 'MCF_SCHEMA_INVALID', file);
    unknown(
      item,
      [
        'id',
        'source',
        'media_type',
        'title',
        'description',
        'creator',
        'license',
        'attribution_url',
        'integrity',
        'language',
        'captions',
        'transcript',
        'audio_description',
        'alternates',
        'extensions',
      ],
      issues,
      'MCF_SCHEMA_INVALID',
      file,
    );
    if (item.language) language(item.language, issues, file);
    for (const caption of Array.isArray(item.captions) ? item.captions : []) {
      const entry = object(caption);
      if (
        !entry ||
        typeof entry.source !== 'string' ||
        typeof entry.language !== 'string' ||
        !['captions', 'subtitles', 'descriptions'].includes(String(entry.kind))
      )
        add(issues, 'MCF_SCHEMA_INVALID', file, 'Invalid caption declaration.');
    }
    for (const alternate of Array.isArray(item.alternates) ? item.alternates : []) {
      const entry = object(alternate);
      if (
        !entry ||
        typeof entry.source !== 'string' ||
        !['accessible_alternative', 'low_bandwidth', 'print', 'transcoded'].includes(
          String(entry.purpose),
        )
      )
        add(issues, 'MCF_SCHEMA_INVALID', file, 'Invalid asset alternate declaration.');
    }
    return {
      ...item,
      id: id(item.id, issues, file),
      source: string(item, 'source', issues, 'MCF_SCHEMA_INVALID', file),
    };
  });
  duplicate(
    result.map((item) => item.id),
    issues,
    file,
    'Asset',
  );
  return result;
}

async function validateAssets(root: string, declared: Asset[] | undefined, issues: Diagnostic[]) {
  for (const asset of declared ?? []) {
    const local = await safeFile(root, asset.source, 'manifest.yaml', issues);
    for (const nested of [
      ...(Array.isArray(asset.captions) ? asset.captions : []),
      ...(Array.isArray(asset.alternates) ? asset.alternates : []),
      asset.transcript,
      asset.audio_description,
    ]) {
      const value = object(nested);
      if (value?.source) await safeFile(root, value.source, 'manifest.yaml', issues);
      if (value?.language) language(value.language, issues, 'manifest.yaml');
    }
    if (local && typeof asset.integrity === 'string') {
      const match = asset.integrity.match(/^sha(256|384|512)-(.+)$/);
      if (!match)
        add(
          issues,
          'MCF_SCHEMA_INVALID',
          'manifest.yaml',
          `Invalid integrity for asset "${asset.id}".`,
        );
      else {
        const actual = crypto
          .createHash(`sha${match[1]}`)
          .update(await fs.readFile(local))
          .digest('base64');
        if (actual !== match[2])
          add(
            issues,
            'MCF_ASSET_INTEGRITY_MISMATCH',
            'manifest.yaml',
            `Integrity mismatch for asset "${asset.id}".`,
            asset.id,
          );
      }
    }
  }
}

export async function parsePackage11(
  root: string,
  manifest: Data,
  issues: Diagnostic[],
  sourceType: 'directory' | 'archive',
  supportedExtensions = new Set<string>(),
): Promise<McfPackage> {
  const kind = (manifest.kind ?? 'course') as PackageKind;
  if (!KINDS.has(kind))
    add(
      issues,
      'MCF_PACKAGE_KIND_UNSUPPORTED',
      'manifest.yaml',
      `Unsupported package kind "${String(kind)}".`,
    );
  unknown(
    manifest,
    [
      'mcf',
      'kind',
      'id',
      'title',
      'language',
      'version',
      'cover',
      ...COMMON_METADATA,
      'relationships',
      'assets',
      'rubrics',
      'extensions',
      ...(kind === 'course'
        ? ['chapters']
        : kind === 'module'
          ? ['lessons']
          : kind === 'lesson' || kind === 'question_bank'
            ? ['entry']
            : []),
    ],
    issues,
    'MCF_SCHEMA_INVALID',
    'manifest.yaml',
  );
  const packageRubrics = parseRubrics(manifest.rubrics, 'manifest.yaml', issues);
  const declaredAssets = assets(manifest.assets, 'manifest.yaml', issues);
  const base = {
    ...manifest,
    mcf: '1.1' as const,
    kind,
    id: id(manifest.id, issues, 'manifest.yaml'),
    title: string(manifest, 'title', issues, 'MCF_SCHEMA_INVALID', 'manifest.yaml'),
    language: language(manifest.language, issues, 'manifest.yaml'),
    root,
    sourceType,
    diagnostics: issues,
    rubrics: packageRubrics,
    assets: declaredAssets,
    extensions: extensions(manifest.extensions, issues, 'manifest.yaml', supportedExtensions),
  };
  await validateAssets(root, declaredAssets, issues);
  for (const relationship of Array.isArray(manifest.relationships) ? manifest.relationships : []) {
    const item = object(relationship);
    if (!item || typeof item.package !== 'string' || !ID.test(item.package))
      add(issues, 'MCF_SCHEMA_INVALID', 'manifest.yaml', 'Invalid relationship package.');
    if (item?.language) language(item.language, issues, 'manifest.yaml');
    if (
      item?.href !== undefined &&
      !(
        (typeof item.href === 'string' && /^https:\/\/[^/]+/i.test(item.href)) ||
        (typeof item.href === 'string' && validPackagePath(item.href) && item.href.includes('/'))
      )
    )
      add(
        issues,
        'MCF_SCHEMA_INVALID',
        'manifest.yaml',
        `Invalid relationship href "${String(item?.href)}".`,
      );
  }
  if (kind === 'course') {
    const chapters: Chapter[] = [];
    if (!Array.isArray(manifest.chapters) || !manifest.chapters.length)
      add(
        issues,
        'MCF_SCHEMA_INVALID',
        'manifest.yaml',
        'Course chapters must be a non-empty ordered list.',
      );
    for (const entry of Array.isArray(manifest.chapters) ? manifest.chapters : []) {
      const declaration = object(entry);
      const source = declaration?.source;
      if (typeof source !== 'string' || !source.startsWith('chapters/')) {
        add(
          issues,
          typeof source === 'string' && source.split('/').includes('..')
            ? 'MCF_PATH_TRAVERSAL'
            : 'MCF_PATH_INVALID',
          'manifest.yaml',
          `Invalid chapter source "${String(source)}".`,
        );
        continue;
      }
      const chapterDir = await safeFile(root, source, 'manifest.yaml', issues, false);
      if (!chapterDir) continue;
      const chapterFile = `${source}/chapter.yaml`;
      const data = record(
        await readYaml(root, chapterFile, issues),
        issues,
        'MCF_SCHEMA_INVALID',
        chapterFile,
      );
      unknown(
        data,
        [
          'id',
          'title',
          ...COMMON_METADATA.filter((key) => key !== 'authors' && key !== 'license'),
          'lessons',
          'extensions',
        ],
        issues,
        'MCF_SCHEMA_INVALID',
        chapterFile,
      );
      const lessons: Lesson[] = [];
      if (!Array.isArray(data.lessons) || !data.lessons.length)
        add(issues, 'MCF_SCHEMA_INVALID', chapterFile, 'Chapter lessons must be non-empty.');
      for (const reference of Array.isArray(data.lessons) ? data.lessons : []) {
        if (
          typeof reference !== 'string' ||
          !reference.startsWith('lessons/') ||
          !reference.endsWith('.mcf')
        ) {
          add(
            issues,
            'MCF_PATH_INVALID',
            chapterFile,
            `Invalid lesson path "${String(reference)}".`,
          );
          continue;
        }
        const relative = `${source}/${reference}`;
        const lessonFile = await safeFile(root, relative, chapterFile, issues);
        if (lessonFile)
          lessons.push(
            parseLesson11(
              await fs.readFile(lessonFile, 'utf8'),
              relative,
              issues,
              packageRubrics,
              supportedExtensions,
            ),
          );
      }
      chapters.push({
        ...data,
        id: id(data.id, issues, chapterFile),
        title: string(data, 'title', issues, 'MCF_SCHEMA_INVALID', chapterFile),
        description: typeof data.description === 'string' ? data.description : undefined,
        source,
        lessons,
      });
    }
    duplicate(
      chapters.map((chapter) => chapter.id),
      issues,
      'manifest.yaml',
      'Chapter',
    );
    duplicate(
      chapters.flatMap((chapter) => chapter.lessons.map((lesson) => lesson.id)),
      issues,
      'manifest.yaml',
      'Lesson',
    );
    await validateRichReferences(
      root,
      chapters.flatMap((chapter) => chapter.lessons),
      declaredAssets,
      issues,
    );
    return { ...base, kind: 'course', chapters };
  }
  if (kind === 'module') {
    const lessons: Lesson[] = [];
    for (const entry of Array.isArray(manifest.lessons) ? manifest.lessons : []) {
      const source = object(entry)?.source;
      const lessonFile = await safeFile(root, source, 'manifest.yaml', issues);
      if (lessonFile && typeof source === 'string')
        lessons.push(
          parseLesson11(
            await fs.readFile(lessonFile, 'utf8'),
            source,
            issues,
            packageRubrics,
            supportedExtensions,
          ),
        );
    }
    if (!lessons.length)
      add(issues, 'MCF_SCHEMA_INVALID', 'manifest.yaml', 'Module lessons must be non-empty.');
    duplicate(
      lessons.map((lesson) => lesson.id),
      issues,
      'manifest.yaml',
      'Lesson',
    );
    await validateRichReferences(root, lessons, declaredAssets, issues);
    return { ...base, kind: 'module', lessons };
  }
  if (kind === 'lesson') {
    const entry = typeof manifest.entry === 'string' ? manifest.entry : '';
    const lessonFile = await safeFile(root, entry, 'manifest.yaml', issues);
    const lesson = lessonFile
      ? parseLesson11(
          await fs.readFile(lessonFile, 'utf8'),
          entry,
          issues,
          packageRubrics,
          supportedExtensions,
        )
      : { id: 'invalid', title: '', source: entry, activities: [] };
    await validateRichReferences(root, [lesson], declaredAssets, issues);
    return { ...base, kind: 'lesson', entry, lesson };
  }
  if (kind === 'question_bank') {
    const entry = typeof manifest.entry === 'string' ? manifest.entry : '';
    const bankFile = await safeFile(root, entry, 'manifest.yaml', issues);
    const bank = bankFile
      ? record(await readYaml(root, entry, issues), issues, 'MCF_SCHEMA_INVALID', entry)
      : {};
    const questions = Array.isArray(bank.questions)
      ? bank.questions.flatMap((value) => {
          const question = parseQuestion11(value, entry, issues, supportedExtensions);
          return question ? [question] : [];
        })
      : [];
    if (!questions.length)
      add(issues, 'MCF_SCHEMA_INVALID', entry, 'Question bank requires questions.');
    duplicate(
      questions.map((question) => question.id),
      issues,
      entry,
      'Question',
    );
    return { ...base, kind: 'question_bank', entry, questions };
  }
  if (!declaredAssets?.length)
    add(issues, 'MCF_SCHEMA_INVALID', 'manifest.yaml', 'Asset collection requires assets.');
  return { ...base, kind: 'asset_collection' };
}

async function validateRichReferences(
  root: string,
  lessons: Lesson[],
  declaredAssets: Asset[] | undefined,
  issues: Diagnostic[],
) {
  const assetIds = new Set((declaredAssets ?? []).map((asset) => asset.id));
  for (const lesson of lessons)
    for (const activity of lesson.activities) {
      const fields = [
        activity.content,
        ...activity.questions.flatMap((question) => [
          question.prompt,
          question.hint ?? '',
          question.explanation ?? '',
          ...(question.options ?? []).flatMap((item) => [item.text, item.feedback ?? '']),
          ...(question.premises ?? []).flatMap((item) => [item.text, item.feedback ?? '']),
          ...(question.responses ?? []).flatMap((item) => [item.text, item.feedback ?? '']),
          ...(question.items ?? []).flatMap((item) => [item.text, item.feedback ?? '']),
        ]),
      ];
      for (const field of fields)
        for (const { href } of markdownReferences(field)) {
          if (href.startsWith('asset:')) {
            if (!assetIds.has(href.slice(6)))
              add(
                issues,
                'MCF_ASSET_REFERENCE_UNRESOLVED',
                lesson.source,
                `Unknown asset "${href.slice(6)}".`,
              );
          } else if (/^(?:https:|youtube:|mailto:|#)/i.test(href)) {
            // Valid remote references are not fetched during source validation.
          } else {
            const relative = path
              .relative(root, path.resolve(path.dirname(path.join(root, lesson.source)), href))
              .split(path.sep)
              .join('/');
            await safeFile(root, relative, lesson.source, issues);
          }
        }
    }
}
