import { marked, type Token } from 'marked';
import { protectMath } from './math.js';
import type { FigureSource } from './interactive/types.js';
import type { Course, Lesson, Question, Rubric, Steps } from './model.js';

export interface MarkdownReference {
  kind: 'link' | 'image';
  href: string;
}

/**
 * Extract CommonMark links and images from Marked's token tree. This keeps
 * validation, copying, and rendering aligned for inline and reference forms.
 * Math is opaque: `$[a](b)$` holds no link. `prices` is the rule of 1.2, see `protectMath`.
 */
export function markdownReferences(source: string, prices = false): MarkdownReference[] {
  const references: MarkdownReference[] = [];
  const tokens = marked.lexer(protectMath(source, prices).source, { async: false });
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

const strings = (values: unknown[]): string[] =>
  values.filter((value): value is string => typeof value === 'string' && value !== '');
type Labelled = ReadonlyArray<{ label?: string }>;
const labels = (items: Labelled | undefined) => (items ?? []).map((item) => item.label);

/** Every rich-content string of a figure. Labels inside a view are label text, not rich. */
export function figureFields(figure: FigureSource): string[] {
  const { parameters, definitions, observations, model, fallback } = figure;
  return strings([
    figure.title,
    figure.caption,
    fallback?.text,
    ...(fallback?.table?.columns ?? []),
    ...(fallback?.table?.rows ?? []).flat(),
    ...labels(parameters),
    ...(parameters ?? []).flatMap((item) => labels(item.choices)),
    ...labels(definitions),
    ...labels((observations ?? []).filter((item) => typeof item !== 'string')),
    model?.time.label,
    ...labels(model?.state),
    ...figure.views.flatMap((view) => [
      view.title,
      ...(view.type === 'table' ? labels(view.columns) : []),
      ...(['marks', 'nodes', 'events', 'components'] as const).flatMap((key) =>
        ((view as unknown as Record<string, Array<{ detail?: string }>>)[key] ?? []).map(
          (item) => item.detail,
        ),
      ),
    ]),
  ]);
}
/** Every rich-content string of a steps block, without those of its checks. */
export function stepsFields(steps: Steps): string[] {
  return strings([
    steps.title,
    steps.introduction,
    steps.conclusion,
    ...steps.steps.flatMap((step) => [step.title, step.content, step.hint]),
  ]);
}

/** Every rich-content string of a lesson, or only those outside its objects. */
export function lessonFields(lesson: Lesson, outside = false): string[] {
  return [
    ...rubricFields(lesson.rubrics),
    ...lesson.activities.flatMap((activity) => [
      activity.content,
      ...(outside
        ? []
        : [
            ...activity.questions.flatMap(questionFields),
            ...(activity.blocks ?? []).flatMap((block) =>
              block.kind === 'figure'
                ? figureFields(block.figure as unknown as FigureSource)
                : block.kind === 'steps'
                  ? [
                      ...stepsFields(block.steps),
                      ...block.steps.steps.flatMap((step) =>
                        step.check ? questionFields(step.check as unknown as Question) : [],
                      ),
                    ]
                  : [],
            ),
          ]),
    ]),
  ];
}
export { rubricFields };

/** Package-relative paths of the local files that the rich content of a lesson refers to. */
export function referencedFiles(course: Course, lesson: Lesson): string[] {
  const files = new Set<string>();
  const directory = lesson.source.split('/').slice(0, -1);
  for (const field of [...lessonFields(lesson), ...rubricFields(course.rubrics)])
    for (const { href } of markdownReferences(field, course.mcf === '1.2-rc.1')) {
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
