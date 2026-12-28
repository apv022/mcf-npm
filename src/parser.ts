import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import { readLesson, type GrammarFault } from './lesson-grammar.js';
import type { Activity, Chapter, Course, Lesson, Question, ValidationIssue } from './model.js';
import { ValidationError } from './model.js';
import {
  isRemoteReference,
  isUnsafeReference,
  localTarget,
  markdownReferences,
} from './references.js';

const ID = /^[a-z][a-z0-9._-]*$/;
const QUESTION_TYPES = new Set([
  'multiple_choice',
  'multiple_select',
  'true_false',
  'numeric',
  'short_answer',
  'essay',
]);
const ACTIVITY_TYPES = new Set(['notes', 'practice', 'assessment']);
type Data = Record<string, unknown>;

const FIELDS = {
  manifest: new Set([
    'mcf',
    'id',
    'title',
    'language',
    'description',
    'authors',
    'license',
    'version',
    'cover',
    'chapters',
  ]),
  chapterEntry: new Set(['source']),
  chapter: new Set(['id', 'title', 'description', 'lessons']),
  lesson: new Set(['id', 'title', 'description', 'authors', 'license']),
  activity: new Set(['type', 'id', 'title', 'passing_score', 'randomize', 'question_pool_size']),
  question: new Set([
    'id',
    'type',
    'prompt',
    'options',
    'answer',
    'hint',
    'explanation',
    'points',
    'required',
    'tolerance',
    'minimum_words',
    'minimum_sentences',
    'keywords',
    'minimum_keywords',
  ]),
  option: new Set(['id', 'text']),
};

function issue(
  issues: ValidationIssue[],
  file: string,
  message: string,
  code = 'MCF_SCHEMA_INVALID',
  line?: number,
) {
  issues.push({
    code,
    file,
    message,
    severity: 'error',
    ...(line === undefined ? {} : { location: { line } }),
  });
}
/** YAML 1.2 core schema: an unquoted date is a string. */
const load = (source: string) => yaml.load(source, { schema: yaml.CORE_SCHEMA });
const yamlCode = (error: unknown, code: string) =>
  /duplicated mapping key/.test((error as Error).message) ? 'MCF_YAML_DUPLICATE_KEY' : code;
function obj(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {};
}
function unknownFields(
  data: Data,
  allowed: Set<string>,
  file: string,
  issues: ValidationIssue[],
  label: string,
  code?: string,
) {
  for (const key of Object.keys(data))
    if (!allowed.has(key))
      issue(issues, file, `${label} has unsupported field "${key}" in MCF 1.0.`, code);
}
function text(
  data: Data,
  key: string,
  file: string,
  issues: ValidationIssue[],
  code?: string,
): string | undefined {
  const value = data[key];
  if (typeof value === 'string' && value.length) return value;
  issue(issues, file, `Required field "${key}" must be a non-empty string.`, code);
  return undefined;
}
function identifier(data: Data, key: string, file: string, issues: ValidationIssue[]): string {
  const value = text(data, key, file, issues) ?? 'invalid';
  if (!ID.test(value))
    issue(issues, file, `Identifier "${value}" must match [a-z][a-z0-9._-]*.`, 'MCF_ID_INVALID');
  return value;
}
function optionalText(
  data: Data,
  key: string,
  file: string,
  issues: ValidationIssue[],
  code?: string,
): string | undefined {
  if (data[key] === undefined) return undefined;
  if (typeof data[key] === 'string') return data[key] as string;
  issue(issues, file, `Optional field "${key}" must be a string.`, code);
  return undefined;
}
function strings(
  value: unknown,
  key: string,
  file: string,
  issues: ValidationIssue[],
  code?: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value) && value.every((x) => typeof x === 'string')) return value;
  issue(issues, file, `Field "${key}" must be a list of strings.`, code);
  return undefined;
}
function portablePath(
  root: string,
  base: string,
  ref: string,
  file: string,
  issues: ValidationIssue[],
): string | undefined {
  if (!ref || ref.includes('\\') || path.isAbsolute(ref) || /^[A-Za-z]:[\\/]/.test(ref)) {
    issue(
      issues,
      file,
      `Path must be a non-empty relative path using forward slashes: ${ref}`,
      'MCF_PATH_INVALID',
    );
    return;
  }
  const resolved = path.resolve(base, ref);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    issue(issues, file, `Path escapes the course root: ${ref}`, 'MCF_PATH_TRAVERSAL');
    return;
  }
  return resolved;
}
async function yamlFile(file: string, display: string, issues: ValidationIssue[]): Promise<Data> {
  try {
    return obj(load(await fs.readFile(file, 'utf8')));
  } catch (error) {
    issue(
      issues,
      display,
      `Invalid YAML: ${(error as Error).message}`,
      (error as NodeJS.ErrnoException).code
        ? 'MCF_FILE_MISSING'
        : yamlCode(error, 'MCF_YAML_INVALID'),
    );
    return {};
  }
}
async function isReallyContained(root: string, candidate: string): Promise<boolean> {
  const [realRoot, realCandidate] = await Promise.all([fs.realpath(root), fs.realpath(candidate)]);
  const relative = path.relative(realRoot, realCandidate);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}
const report = issue;
function parseQuestion(
  raw: string,
  file: string,
  issues: ValidationIssue[],
  line: number,
): Question | undefined {
  const issue = (_issues: unknown, _file: string, message: string, code?: string) =>
    report(issues, file, message, code ?? 'MCF_QUESTION_FIELDS_INVALID', line);
  let data: Data;
  try {
    data = obj(load(raw));
  } catch (error) {
    issue(
      issues,
      file,
      `Invalid mcf-question YAML: ${(error as Error).message}`,
      yamlCode(error, 'MCF_QUESTION_YAML_INVALID'),
    );
    return;
  }
  unknownFields(data, FIELDS.question, file, issues, 'Question', 'MCF_QUESTION_FIELDS_INVALID');
  const id = identifier(data, 'id', file, issues);
  const code = 'MCF_QUESTION_FIELDS_INVALID';
  const type = text(data, 'type', file, issues, code) ?? 'invalid';
  const prompt = text(data, 'prompt', file, issues, code) ?? '';
  if (!QUESTION_TYPES.has(type))
    issue(
      issues,
      file,
      `Question "${id}" has unsupported type "${type}".`,
      'MCF_QUESTION_TYPE_UNSUPPORTED',
    );
  const optionsRaw = data.options;
  let options: { id: string; text: string }[] | undefined;
  if (optionsRaw !== undefined) {
    if (!Array.isArray(optionsRaw)) issue(issues, file, `Question "${id}" options must be a list.`);
    else
      options = optionsRaw.map((entry) => {
        const option = obj(entry);
        unknownFields(
          option,
          FIELDS.option,
          file,
          issues,
          `Option in question "${id}"`,
          'MCF_QUESTION_FIELDS_INVALID',
        );
        return {
          id: identifier(option, 'id', file, issues),
          text: text(option, 'text', file, issues, code) ?? '',
        };
      });
  }
  const optionIds = options?.map((x) => x.id) ?? [];
  if (new Set(optionIds).size !== optionIds.length)
    issue(
      issues,
      file,
      `Question "${id}" has duplicate option IDs.`,
      'MCF_QUESTION_DUPLICATE_OPTION_ID',
    );
  if (type === 'multiple_choice' || type === 'multiple_select') {
    if (!options?.length) issue(issues, file, `Question "${id}" requires options.`);
    const answers = type === 'multiple_select' ? data.answer : [data.answer];
    if (!Array.isArray(answers) || !answers.length || answers.some((x) => typeof x !== 'string'))
      issue(issues, file, `Question "${id}" has an invalid answer.`);
    else
      for (const answer of answers)
        if (!optionIds.includes(answer as string))
          issue(
            issues,
            file,
            `Question "${id}" references answer "${answer}", but no option with that ID exists.`,
            'MCF_QUESTION_ANSWER_REFERENCE_INVALID',
          );
    if (
      type === 'multiple_select' &&
      Array.isArray(data.answer) &&
      new Set(data.answer).size !== data.answer.length
    )
      issue(issues, file, `Question "${id}" answer must not contain duplicate option IDs.`);
  } else if (optionsRaw !== undefined) {
    issue(issues, file, `Question "${id}" type "${type}" must not define options.`);
  } else if (type === 'true_false' && typeof data.answer !== 'boolean')
    issue(issues, file, `Question "${id}" answer must be true or false.`);
  else if (type === 'numeric' && (typeof data.answer !== 'number' || !Number.isFinite(data.answer)))
    issue(issues, file, `Question "${id}" answer must be numeric.`);
  else if (type === 'short_answer' && typeof data.answer !== 'string')
    issue(issues, file, `Question "${id}" answer must be a string.`);
  else if (type === 'essay' && data.answer !== undefined)
    issue(issues, file, `Essay question "${id}" must not define an objective answer.`);
  const essayFields = ['minimum_words', 'minimum_sentences', 'keywords', 'minimum_keywords'];
  if (type !== 'essay' && essayFields.some((field) => data[field] !== undefined))
    issue(issues, file, `Question "${id}" uses essay completion fields but is not an essay.`);
  for (const field of ['minimum_words', 'minimum_sentences', 'minimum_keywords'])
    if (
      data[field] !== undefined &&
      (!Number.isInteger(data[field]) || (data[field] as number) <= 0)
    )
      issue(issues, file, `Essay question "${id}" field "${field}" must be a positive integer.`);
  const keywords = strings(data.keywords, 'keywords', file, issues, code);
  if (data.keywords !== undefined && (!keywords?.length || keywords.some((word) => !word.trim())))
    issue(
      issues,
      file,
      `Essay question "${id}" keywords must be a non-empty list of non-empty strings.`,
    );
  if (
    keywords &&
    new Set(keywords.map((word) => word.toLocaleLowerCase().trim())).size !== keywords.length
  )
    issue(issues, file, `Essay question "${id}" keywords must be distinct.`);
  if (data.minimum_keywords !== undefined && data.keywords === undefined)
    issue(issues, file, `Essay question "${id}" minimum_keywords requires keywords.`);
  if (
    typeof data.minimum_keywords === 'number' &&
    keywords &&
    data.minimum_keywords > keywords.length
  )
    issue(
      issues,
      file,
      `Essay question "${id}" minimum_keywords must not exceed the number of keywords.`,
    );
  if (
    data.tolerance !== undefined &&
    (type !== 'numeric' ||
      typeof data.tolerance !== 'number' ||
      !Number.isFinite(data.tolerance) ||
      data.tolerance < 0)
  )
    issue(issues, file, `Question "${id}" has invalid tolerance.`);
  if (
    data.points !== undefined &&
    (typeof data.points !== 'number' || !Number.isFinite(data.points) || data.points < 0)
  )
    issue(issues, file, `Question "${id}" points must be non-negative.`);
  if (data.required !== undefined && typeof data.required !== 'boolean')
    issue(issues, file, `Question "${id}" required must be boolean.`);
  const hint = optionalText(data, 'hint', file, issues, code);
  const explanation = optionalText(data, 'explanation', file, issues, code);
  return {
    id,
    type: type as Question['type'],
    prompt,
    options,
    answer: data.answer,
    tolerance: data.tolerance as number | undefined,
    hint,
    explanation,
    points: typeof data.points === 'number' ? data.points : 1,
    required: typeof data.required === 'boolean' ? data.required : true,
    minimum_words: data.minimum_words as number | undefined,
    minimum_sentences: data.minimum_sentences as number | undefined,
    keywords,
    minimum_keywords: data.minimum_keywords as number | undefined,
  };
}
const GRAMMAR_CODES: Record<GrammarFault, string> = {
  frontmatter: 'MCF_LESSON_FRONTMATTER_INVALID',
  outside: 'MCF_LESSON_CONTENT_OUTSIDE_ACTIVITY',
  unterminated: 'MCF_ACTIVITY_UNTERMINATED',
  nested: 'MCF_ACTIVITY_NESTED',
  empty: 'MCF_SCHEMA_INVALID',
};
export function parseLessonSource(
  source: string,
  file: string,
  issues: ValidationIssue[] = [],
): Lesson {
  // MCF 1.0 has no lexical grammar of its own. The one of 1.1 decides what is inside a fence.
  const raw = readLesson(
    source,
    { infos: new Set(['mcf-question']), lenient: true },
    (fault, message, line) => issue(issues, file, message, GRAMMAR_CODES[fault], line),
  );
  if (!raw) return { id: 'invalid', title: '', source: file, activities: [] };
  let front: Data = {};
  try {
    front = obj(load(raw.frontmatter));
  } catch (error) {
    issue(
      issues,
      file,
      `Invalid frontmatter YAML: ${(error as Error).message}`,
      yamlCode(error, 'MCF_LESSON_FRONTMATTER_INVALID'),
    );
  }
  unknownFields(
    front,
    FIELDS.lesson,
    file,
    issues,
    'Lesson frontmatter',
    'MCF_LESSON_FRONTMATTER_INVALID',
  );
  const activities: Activity[] = raw.activities.map((item) => {
    const invalid = (message: string, code = 'MCF_ACTIVITY_HEADER_INVALID') =>
      issue(issues, file, message, code, item.headerLine);
    let meta: Data = {};
    try {
      meta = obj(load(item.header));
    } catch (error) {
      invalid(
        `Invalid activity YAML: ${(error as Error).message}`,
        yamlCode(error, 'MCF_ACTIVITY_HEADER_INVALID'),
      );
    }
    unknownFields(meta, FIELDS.activity, file, issues, 'Activity', 'MCF_ACTIVITY_HEADER_INVALID');
    const id = identifier(meta, 'id', file, issues);
    const type = text(meta, 'type', file, issues, 'MCF_ACTIVITY_HEADER_INVALID') ?? 'invalid';
    if (!ACTIVITY_TYPES.has(type))
      invalid(`Activity "${id}" has unsupported type "${type}".`, 'MCF_ACTIVITY_TYPE_UNSUPPORTED');
    if (
      meta.passing_score !== undefined &&
      (type !== 'assessment' ||
        typeof meta.passing_score !== 'number' ||
        !Number.isFinite(meta.passing_score) ||
        meta.passing_score < 0 ||
        meta.passing_score > 1)
    )
      invalid(`Activity "${id}" has invalid passing_score.`);
    if (
      meta.randomize !== undefined &&
      (!['practice', 'assessment'].includes(type) || typeof meta.randomize !== 'boolean')
    )
      invalid(`Activity "${id}" has invalid randomize.`);
    if (
      meta.question_pool_size !== undefined &&
      (!['practice', 'assessment'].includes(type) ||
        !Number.isInteger(meta.question_pool_size) ||
        (meta.question_pool_size as number) <= 0)
    )
      invalid(`Activity "${id}" has invalid question_pool_size.`);
    const questions: Question[] = [];
    const content: string[] = [];
    let next = item.body.findIndex((line) => line.trim());
    if (next < 0) next = item.body.length;
    for (const fence of item.fences) {
      content.push(...item.body.slice(next, fence.start));
      next = fence.end + 1;
      const question = parseQuestion(fence.content, file, issues, item.bodyLine + fence.start);
      if (question) questions.push(question);
      content.push('', `<div data-mcf-question="${question?.id ?? 'invalid'}"></div>`, '');
    }
    content.push(...item.body.slice(next));
    if (typeof meta.question_pool_size === 'number' && meta.question_pool_size > questions.length)
      invalid(
        `Activity "${id}" question_pool_size exceeds its ${questions.length} available questions.`,
        'MCF_QUESTION_POOL_INVALID',
      );
    return {
      id,
      type: type as Activity['type'],
      title: optionalText(meta, 'title', file, issues, 'MCF_ACTIVITY_HEADER_INVALID'),
      passing_score: meta.passing_score as number | undefined,
      randomize: meta.randomize as boolean | undefined,
      question_pool_size: meta.question_pool_size as number | undefined,
      content: content.join('\n'),
      questions,
    };
  });
  const activityIds = activities.map((activity) => activity.id);
  const questionIds = activities.flatMap((activity) =>
    activity.questions.map((question) => question.id),
  );
  if (new Set(activityIds).size !== activityIds.length)
    issue(issues, file, 'Activity IDs must be unique within the lesson.', 'MCF_ID_DUPLICATE');
  if (new Set(questionIds).size !== questionIds.length)
    issue(issues, file, 'Question IDs must be unique within the lesson.', 'MCF_ID_DUPLICATE');
  const code = 'MCF_LESSON_FRONTMATTER_INVALID';
  return {
    id: identifier(front, 'id', file, issues),
    title: text(front, 'title', file, issues, code) ?? '',
    description: optionalText(front, 'description', file, issues, code),
    authors: strings(front.authors, 'authors', file, issues, code),
    license: optionalText(front, 'license', file, issues, code),
    source: file,
    activities,
  };
}
export async function parseCourse10(input: string): Promise<Course> {
  const root = path.resolve(input);
  const issues: ValidationIssue[] = [];
  const manifestPath = path.join(root, 'manifest.yaml');
  try {
    if (!(await fs.stat(root)).isDirectory()) throw new Error();
  } catch {
    throw new ValidationError([
      {
        code: 'MCF_PACKAGE_ENTRY_MISSING',
        file: input,
        message: 'Course directory does not exist.',
        severity: 'error',
      },
    ]);
  }
  const manifest = await yamlFile(manifestPath, 'manifest.yaml', issues);
  unknownFields(manifest, FIELDS.manifest, 'manifest.yaml', issues, 'Manifest');
  if (manifest.mcf !== '1.0')
    issue(
      issues,
      'manifest.yaml',
      `Unsupported MCF version "${String(manifest.mcf)}". This parser reads "1.0".`,
      'MCF_VERSION_UNSUPPORTED',
    );
  const chaptersDir = path.join(root, 'chapters');
  try {
    if (!(await fs.stat(chaptersDir)).isDirectory()) throw new Error();
  } catch {
    issue(issues, 'manifest.yaml', 'Required chapters/ directory does not exist.');
  }
  const chapterRefs = manifest.chapters;
  const chapters: Chapter[] = [];
  if (!Array.isArray(chapterRefs) || !chapterRefs.length)
    issue(issues, 'manifest.yaml', 'Field "chapters" must be a non-empty ordered list.');
  else
    for (const entry of chapterRefs) {
      const chapterEntry = obj(entry);
      unknownFields(
        chapterEntry,
        FIELDS.chapterEntry,
        'manifest.yaml',
        issues,
        'Chapter declaration',
      );
      const source = chapterEntry.source;
      if (typeof source !== 'string') {
        issue(issues, 'manifest.yaml', 'Each chapter entry must contain source.');
        continue;
      }
      const chapterDir = portablePath(root, root, source, 'manifest.yaml', issues);
      if (!chapterDir) continue;
      const chapterRelative = path.relative(chaptersDir, chapterDir);
      if (
        !source.startsWith('chapters/') ||
        !chapterRelative ||
        chapterRelative.startsWith('..') ||
        path.isAbsolute(chapterRelative)
      )
        issue(
          issues,
          'manifest.yaml',
          `Chapter source must identify a directory under chapters/: ${source}`,
          'MCF_PATH_INVALID',
        );
      try {
        if (!(await fs.stat(chapterDir)).isDirectory()) throw new Error();
        if (!(await isReallyContained(root, chapterDir))) {
          issue(
            issues,
            'manifest.yaml',
            `Chapter path escapes the course root: ${source}`,
            'MCF_PATH_TRAVERSAL',
          );
          continue;
        }
      } catch {
        issue(
          issues,
          'manifest.yaml',
          `Chapter path does not exist: ${source}`,
          'MCF_FILE_MISSING',
        );
        continue;
      }
      const display = `${source}/chapter.yaml`;
      const data = await yamlFile(path.join(chapterDir, 'chapter.yaml'), display, issues);
      unknownFields(data, FIELDS.chapter, display, issues, 'Chapter');
      try {
        if (!(await fs.stat(path.join(chapterDir, 'lessons'))).isDirectory()) throw new Error();
      } catch {
        issue(issues, display, 'Required lessons/ directory does not exist.');
      }
      const lessons: Lesson[] = [];
      const lessonSources = new Map<string, string>();
      const refs = data.lessons;
      if (!Array.isArray(refs) || !refs.length)
        issue(issues, display, 'Field "lessons" must be a non-empty ordered list.');
      else
        for (const ref of refs) {
          if (typeof ref !== 'string') {
            issue(issues, display, 'Lesson entries must be paths.');
            continue;
          }
          const lessonPath = portablePath(root, chapterDir, ref, display, issues);
          if (!lessonPath) continue;
          const lessonsDir = path.join(chapterDir, 'lessons');
          const lessonRelative = path.relative(lessonsDir, lessonPath);
          if (
            !ref.startsWith('lessons/') ||
            !lessonRelative ||
            lessonRelative.startsWith('..') ||
            path.isAbsolute(lessonRelative) ||
            path.extname(lessonPath) !== '.mcf'
          )
            issue(
              issues,
              display,
              `Lesson must be a .mcf file under lessons/: ${ref}`,
              'MCF_PATH_INVALID',
            );
          try {
            if (!(await isReallyContained(root, lessonPath))) {
              issue(
                issues,
                display,
                `Lesson path escapes the course root: ${ref}`,
                'MCF_PATH_TRAVERSAL',
              );
              continue;
            }
            const realLessonPath = await fs.realpath(lessonPath);
            const previous = lessonSources.get(realLessonPath);
            if (previous) {
              issue(
                issues,
                display,
                `Duplicate lesson declaration "${ref}" resolves to the same file as "${previous}".`,
              );
              continue;
            }
            lessonSources.set(realLessonPath, ref);
            lessons.push(
              parseLessonSource(
                await fs.readFile(lessonPath, 'utf8'),
                path.relative(root, lessonPath).split(path.sep).join('/'),
                issues,
              ),
            );
          } catch {
            issue(issues, display, `Lesson path does not exist: ${ref}`, 'MCF_FILE_MISSING');
          }
        }
      chapters.push({
        id: identifier(data, 'id', display, issues),
        title: text(data, 'title', display, issues) ?? '',
        description: optionalText(data, 'description', display, issues),
        source,
        lessons,
      });
    }
  const chapterIds = chapters.map((chapter) => chapter.id);
  if (new Set(chapterIds).size !== chapterIds.length)
    issue(
      issues,
      'manifest.yaml',
      'Chapter IDs must be unique within the course.',
      'MCF_ID_DUPLICATE',
    );
  const lessonSources = new Map<string, Set<string>>();
  for (const lesson of chapters.flatMap((chapter) => chapter.lessons)) {
    const sources = lessonSources.get(lesson.id) ?? new Set<string>();
    sources.add(lesson.source);
    lessonSources.set(lesson.id, sources);
  }
  if ([...lessonSources.values()].some((sources) => sources.size > 1))
    issue(
      issues,
      'manifest.yaml',
      'Distinct lesson files must use unique lesson IDs within the course.',
      'MCF_ID_DUPLICATE',
    );
  const course: Course = {
    mcf: '1.0',
    kind: 'course',
    id: identifier(manifest, 'id', 'manifest.yaml', issues),
    title: text(manifest, 'title', 'manifest.yaml', issues) ?? '',
    language: text(manifest, 'language', 'manifest.yaml', issues) ?? '',
    description: optionalText(manifest, 'description', 'manifest.yaml', issues),
    authors: strings(manifest.authors, 'authors', 'manifest.yaml', issues),
    license: optionalText(manifest, 'license', 'manifest.yaml', issues),
    version: optionalText(manifest, 'version', 'manifest.yaml', issues),
    cover: optionalText(manifest, 'cover', 'manifest.yaml', issues),
    root,
    chapters,
    diagnostics: [],
    sourceType: 'directory',
  };
  const checkReference = async (ref: string, lesson?: Lesson) => {
    const display = lesson?.source ?? 'manifest.yaml';
    if (isRemoteReference(ref)) {
      if (/^youtube:/i.test(ref)) {
        if (!/^youtube:[A-Za-z0-9_-]+$/.test(ref))
          issue(issues, display, `Invalid YouTube provider reference: ${ref}`);
        return;
      }
      if (/^(?:mailto:|#)/i.test(ref)) return;
      try {
        const url = new URL(ref);
        if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new Error();
      } catch {
        issue(issues, display, `Invalid remote URL: ${ref}`);
      }
      return;
    }
    if (isUnsafeReference(ref)) {
      issue(issues, display, `This link is not safe: ${ref}`, 'MCF_SECURITY_POLICY_REJECTED');
      return;
    }
    const base = lesson ? path.dirname(path.join(root, lesson.source)) : root;
    const target = lesson ? localTarget(ref) : ref;
    const resolved = portablePath(root, base, target, display, issues);
    if (!resolved) return;
    try {
      if (!(await fs.stat(resolved)).isFile()) throw new Error();
      if (!(await isReallyContained(root, resolved))) {
        issue(issues, display, `Path escapes the course root: ${ref}`, 'MCF_PATH_TRAVERSAL');
      }
    } catch {
      issue(issues, display, `Referenced local asset does not exist: ${ref}`, 'MCF_FILE_MISSING');
    }
  };
  if (course.cover) await checkReference(course.cover);
  for (const lesson of chapters.flatMap((chapter) => chapter.lessons)) {
    const richFields = lesson.activities.flatMap((activity) => [
      activity.content,
      ...activity.questions.flatMap((q) => [
        q.prompt,
        q.hint ?? '',
        q.explanation ?? '',
        ...(q.options ?? []).map((o) => o.text),
      ]),
    ]);
    for (const content of richFields) {
      for (const { href } of markdownReferences(content)) await checkReference(href, lesson);
    }
  }
  if (issues.some((x) => x.severity === 'error')) throw new ValidationError(issues);
  return course;
}

export { parseCourse } from './package.js';
