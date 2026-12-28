import { marked, type Token } from 'marked';
import { protectMath } from './math.js';
import type { Course, Lesson, Question, Rubric } from './model.js';

export interface MarkdownReference {
  kind: 'link' | 'image';
  href: string;
}

/**
 * Extract CommonMark links and images from Marked's token tree. This keeps
 * validation, copying, and rendering aligned for inline and reference forms.
 * Math is opaque: `$[a](b)$` holds no link.
 */
export function markdownReferences(source: string): MarkdownReference[] {
  const references: MarkdownReference[] = [];
  const tokens = marked.lexer(protectMath(source).source, { async: false });
  marked.walkTokens(tokens, (token: Token) => {
    if (token.type === 'link' || token.type === 'image')
      references.push({ kind: token.type, href: decodeReferences(token.href) });
  });
  return references;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** Character references in a link target; Marked leaves them as they are written. */
export function decodeReferences(target: string): string {
  return target.replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(\w+));/g,
    (all, dec, hex, name) => {
      if (name) return NAMED[name] ?? all;
      const code = dec ? Number(dec) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );
}

export function isRemoteReference(reference: string): boolean {
  return /^(?:https?:|mailto:|#|youtube:)/i.test(reference);
}
/** Schemes that Section 22 calls active or that reach outside the package. */
export function isUnsafeReference(reference: string): boolean {
  // Browsers ignore these characters inside a scheme.
  return /^(?:javascript|vbscript|data|file|blob):/i.test(reference.replace(/[\0-\x20]/g, ''));
}

/** The file part of a relative target: without query and fragment, percent-decoded. */
export function localTarget(reference: string): string {
  const path = reference.replace(/[?#].*$/s, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function rubricFields(rubrics: readonly Rubric[] | undefined): string[] {
  return (rubrics ?? []).flatMap((rubric) => [
    rubric.description ?? '',
    ...rubric.criteria.flatMap((criterion) => [
      criterion.description,
      ...criterion.levels.map((level) => level.description),
    ]),
  ]);
}

/** Every rich-content string of a question, feedback and labels included. */
export function questionFields(question: Question): string[] {
  const items = [question.options, question.premises, question.responses, question.items];
  const labels = [question.row_labels, question.column_labels];
  return [
    question.prompt,
    question.hint,
    question.explanation,
    ...items.flatMap((list) => (list ?? []).flatMap((item) => [item.text, item.feedback])),
    ...(question.feedback_cases ?? []).map((item) => item.feedback),
    ...(question.checks ?? []).map((item) => item.feedback),
    ...labels.flatMap((list) => list ?? []),
    ...(question.columns ?? []).map((item) => item.label),
    ...(question.tests ?? []).map((item) => item.description),
  ].filter((text): text is string => !!text);
}

/** Every rich-content string of a figure or steps mapping. */
function blockFields(value: unknown, key = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => blockFields(item, key));
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([name, item]) =>
      name === 'extensions' ? [] : blockFields(item, name),
    );
  return typeof value === 'string' && RICH_KEYS.has(key) ? [value] : [];
}
// `label` and `text` are label text inside a view and rich elsewhere; reading a link in the
// former costs nothing, because a label with Markdown link syntax would be a mistake anyway.
const RICH_KEYS = new Set([
  'title',
  'caption',
  'detail',
  'content',
  'hint',
  'introduction',
  'conclusion',
  'prompt',
  'explanation',
  'feedback',
]);

/** Every rich-content string of a lesson. */
export function lessonFields(lesson: Lesson): string[] {
  return [
    ...rubricFields(lesson.rubrics),
    ...lesson.activities.flatMap((activity) => [
      activity.content,
      ...activity.questions.flatMap(questionFields),
      ...(activity.blocks ?? []).flatMap((block) =>
        block.kind === 'figure'
          ? [
              ...blockFields(block.figure),
              ...fallbackFields(block.figure.fallback),
              ...(block.figure.parameters ?? []).map((item) => item.label),
            ]
          : block.kind === 'steps'
            ? [
                ...blockFields({ ...block.steps, steps: [] }),
                ...block.steps.steps.flatMap((step) => [
                  ...blockFields({ ...step, check: undefined }),
                  ...(step.check ? questionFields(step.check as unknown as Question) : []),
                ]),
              ]
            : [],
      ),
    ]),
  ];
}
function fallbackFields(
  fallback: { text?: string; table?: { columns: string[]; rows: unknown[][] } } | undefined,
): string[] {
  return [
    ...(fallback?.text ? [fallback.text] : []),
    ...(fallback?.table?.columns ?? []),
    ...(fallback?.table?.rows ?? []).flat().filter((cell) => typeof cell === 'string'),
  ];
}
export { rubricFields };

/** Package-relative paths of the local files that the rich content of a lesson refers to. */
export function referencedFiles(course: Course, lesson: Lesson): string[] {
  const files = new Set<string>();
  const directory = lesson.source.split('/').slice(0, -1);
  for (const field of [...lessonFields(lesson), ...rubricFields(course.rubrics)])
    for (const { href } of markdownReferences(field)) {
      if (isRemoteReference(href) || isUnsafeReference(href)) continue;
      const file = href.startsWith('asset:')
        ? course.assets?.find((asset) => asset.id === href.slice(6))?.source
        : resolvePackagePath(directory, localTarget(href));
      if (file) files.add(file);
    }
  for (const activity of lesson.activities)
    for (const block of activity.blocks ?? [])
      if (block.kind === 'figure')
        for (const target of figureFiles(block.figure)) {
          const file = target.startsWith('asset:')
            ? course.assets?.find((asset) => asset.id === target.slice(6))?.source
            : target;
          if (file) files.add(file);
        }
  return [...files];
}

/** Package paths and `asset:ID` targets in the fields of a figure. */
export function figureFiles(figure: {
  fallback?: { image?: string };
  datasets?: Array<{ source?: string }>;
  views?: Array<{ marks?: Array<{ type?: string; source?: unknown }> }>;
}): string[] {
  return [
    figure.fallback?.image,
    ...(figure.datasets ?? []).map((dataset) => dataset.source),
    ...(figure.views ?? []).flatMap((view) =>
      (view.marks ?? []).filter((mark) => mark.type === 'image').map((mark) => mark.source),
    ),
  ].filter((target): target is string => typeof target === 'string');
}

/** Resolve `target` from a folder of the package; undefined when it leaves the package. */
export function resolvePackagePath(directory: string[], target: string): string | undefined {
  if (!target || target.startsWith('/') || target.includes('\\') || /^[A-Za-z]:/.test(target))
    return;
  const result = [...directory];
  for (const segment of target.split('/')) {
    if (segment === '..') {
      if (!result.length) return;
      result.pop();
    } else if (segment !== '.' && segment !== '') result.push(segment);
  }
  return result.join('/');
}
