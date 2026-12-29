/** Static HTML of what MCF 1.2-rc.1 adds: figures with their fallback, steps, and questions. */
import type { Course, Figure, Lesson, Question, Steps } from './model.js';
import { figureFiles } from './references.js';
import { escape, inline } from './html.js';
import { rich, type AssetUrlResolver } from './render.js';

type Rows = Record<string, ReadonlyArray<ReadonlyArray<number | null>>>;
/** What a page gives to the runtime beside the markup of one lesson. */
export interface InteractiveLesson {
  figures: Array<{ figure: Figure; rows?: Rows }>;
  steps: Steps[];
  /** Questions in worked examples; they are formative and belong to no activity. */
  checks: Question[];
  /** URL of each package path or `asset:ID` that a figure draws. */
  assets: Record<string, string>;
  /** HTML of each rich string that the runtime shows, by its source. */
  rich: Record<string, string>;
}

const blocksOf = (lesson: Lesson) => lesson.activities.flatMap((item) => item.blocks ?? []);
export const figuresOf = (lesson: Lesson): Figure[] =>
  blocksOf(lesson).flatMap((block) => (block.kind === 'figure' ? [block.figure] : []));
export const stepsOf = (lesson: Lesson): Steps[] =>
  blocksOf(lesson).flatMap((block) => (block.kind === 'steps' ? [block.steps] : []));
/** Question types whose input the runtime makes. */
export const RUNTIME_TYPES: ReadonlySet<string> = new Set([
  'expression',
  'matrix',
  'manipulative',
  'observation',
  'code',
]);

/** Whether the pages of a course need the 1.2 runtime. */
export function needsRuntime(course: Course): boolean {
  return course.chapters
    .flatMap((chapter) => chapter.lessons)
    .some(
      (lesson) =>
        blocksOf(lesson).some((block) => block.kind === 'figure' || block.kind === 'steps') ||
        lesson.activities.some((activity) =>
          activity.questions.some((question) => RUNTIME_TYPES.has(question.type)),
        ),
    );
}

/** The question of a `check` with the defaults that a reader works with. */
export const checkQuestion = (check: NonNullable<Steps['steps'][number]['check']>): Question => ({
  ...check,
  points: 1,
  required: false,
  evaluation: 'automatic',
});

/** Rich strings that the runtime shows for figures, steps, and question inputs. */
function richStrings(lesson: Lesson): Set<string> {
  const found = new Set<string>();
  const add = (...values: unknown[]) => {
    for (const value of values) if (typeof value === 'string') found.add(value);
  };
  const labels = (list: unknown) => {
    for (const item of Array.isArray(list) ? list : []) {
      add(item?.label);
      labels(item?.choices);
    }
  };
  for (const figure of figuresOf(lesson)) {
    labels(figure.parameters);
    labels(figure.definitions);
    labels(figure.observations);
    const model = figure.model as { time?: { label?: unknown }; state?: unknown } | undefined;
    add(figure.title, figure.caption, model?.time?.label);
    labels(model?.state);
    for (const view of figure.views) {
      add(view.title);
      if (view.type === 'table') labels(view.columns);
      for (const list of [view.marks, view.nodes, view.events, view.components])
        for (const item of Array.isArray(list) ? list : []) add(item?.detail);
    }
  }
  for (const block of stepsOf(lesson)) {
    add(block.title, block.introduction, block.conclusion);
    for (const step of block.steps) add(step.title, step.content, step.hint);
  }
  for (const question of lesson.activities.flatMap((activity) => activity.questions)) {
    add(...(question.row_labels ?? []), ...(question.column_labels ?? []));
    labels(question.columns);
    add(...(question.tests ?? []).map((item) => item.description));
  }
  return found;
}

const targetUrl = (target: string, course: Course, resolveAsset?: AssetUrlResolver) => {
  const file = target.startsWith('asset:')
    ? course.assets?.find((asset) => asset.id === target.slice(6))?.source
    : target;
  return file === undefined ? undefined : (resolveAsset?.(file) ?? `../${file}`);
};
const encoded = (url: string) =>
  url.startsWith('data:')
    ? url
    : url.split('/').map(encodeURIComponent).join('/').replace(/%3A/g, ':');

export function interactiveLesson(
  lesson: Lesson,
  course: Course,
  rows: (figure: Figure) => Rows | undefined,
  resolveAsset?: AssetUrlResolver,
): InteractiveLesson {
  const figures = figuresOf(lesson);
  const steps = stepsOf(lesson);
  const targets = new Set(figures.flatMap((figure) => figureFiles({ views: figure.views })));
  return {
    figures: figures.map((figure) => {
      // The fallback is in the page already.
      const { fallback: _fallback, ...shown } = figure;
      const own = rows(figure);
      return { figure: shown, ...(own ? { rows: own } : {}) };
    }),
    steps,
    checks: steps.flatMap((block) =>
      block.steps.flatMap((step) => (step.check ? [checkQuestion(step.check)] : [])),
    ),
    assets: Object.fromEntries(
      [...targets].flatMap((target) => {
        const url = targetUrl(target, course, resolveAsset);
        return url === undefined ? [] : [[target, encoded(url)]];
      }),
    ),
    rich: Object.fromEntries(
      [...richStrings(lesson)].map((text) => [text, rich(text, lesson, course, resolveAsset)]),
    ),
  };
}

export const figureAnchor = (lesson: Lesson, id: string) =>
  `figure-${encodeURIComponent(lesson.id)}-${encodeURIComponent(id)}`;

/** A figure as a reader without scripts, a printer, or a failed runtime shows it (33.2). */
export function figureHtml(
  figure: Figure,
  lesson: Lesson,
  course: Course,
  resolveAsset?: AssetUrlResolver,
): string {
  const html = (text: string) => rich(text, lesson, course, resolveAsset);
  const { fallback } = figure;
  const image = fallback?.image && targetUrl(fallback.image, course, resolveAsset);
  const cell = (value: string | number) =>
    typeof value === 'number' ? escape(value) : inline(html(value));
  const anchor = figureAnchor(lesson, figure.id);
  return `<section class="mcf-figure" id="${escape(anchor)}" data-mcf-figure="${escape(figure.id)}" aria-describedby="${escape(anchor)}-description">
  ${figure.title ? `<h3 class="mcf-figure-title">${inline(html(figure.title))}</h3>` : ''}
  <div class="mcf-figure-fallback">
    ${image ? `<img src="${escape(encoded(image))}" alt="${escape(figure.description)}">` : ''}
    <p class="mcf-figure-description" id="${escape(anchor)}-description">${escape(figure.description)}</p>
    ${
      fallback?.table
        ? `<table><thead><tr>${fallback.table.columns.map((text) => `<th scope="col">${cell(text)}</th>`).join('')}</tr></thead><tbody>${fallback.table.rows
            .map((row) => `<tr>${row.map((value) => `<td>${cell(value)}</td>`).join('')}</tr>`)
            .join('')}</tbody></table>`
        : ''
    }
    ${fallback?.text ? html(fallback.text) : ''}
  </div>
  ${figure.caption ? `<div class="mcf-figure-caption">${html(figure.caption)}</div>` : ''}
</section>`;
}

/** A worked example with every step in full. The runtime opens the steps one at a time. */
export function stepsHtml(
  steps: Steps,
  lesson: Lesson,
  course: Course,
  question: (check: Question) => string,
  resolveAsset?: AssetUrlResolver,
): string {
  const html = (text: string) => rich(text, lesson, course, resolveAsset);
  return `<section class="mcf-steps" data-mcf-steps="${escape(steps.id)}">
  <h3>${inline(html(steps.title))}</h3>
  ${steps.introduction ? html(steps.introduction) : ''}
  <ol>
${steps.steps
  .map(
    (step) => `<li class="mcf-step" data-step="${escape(step.id)}" >
  ${step.title ? `<h4>${inline(html(step.title))}</h4>` : ''}
  ${step.hint ? `<details class="mcf-step-hint"><summary>Hint</summary>${html(step.hint)}</details>` : ''}
  ${html(step.content)}
  ${step.figure ? `<p class="mcf-step-figure"><a href="#${escape(figureAnchor(lesson, step.figure.id))}">Show this step in the figure</a></p>` : ''}
  ${step.check ? question(checkQuestion(step.check)) : ''}
</li>`,
  )
  .join('\n')}
  </ol>
  ${steps.conclusion ? `<div class="mcf-steps-conclusion">${html(steps.conclusion)}</div>` : ''}
</section>`;
}
