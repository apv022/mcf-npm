/** Feature detection and fallback (Section 33 of MCF 1.2-rc.1). */
import { featuresOf } from './interactive/model.js';
import type { FigureSource } from './interactive/types.js';
import type { Diagnostic, Figure, Lesson, McfPackage, Question, Steps } from './model.js';
import { diagnostic } from './yaml-profile.js';

export interface FeatureSet {
  question_types: string[];
  features: string[];
}
const parts = (lesson: Lesson) => {
  const blocks = lesson.activities.flatMap((activity) => activity.blocks ?? []);
  const figures = blocks.flatMap((block) => (block.kind === 'figure' ? [block.figure] : []));
  const steps = blocks.flatMap((block) => (block.kind === 'steps' ? [block.steps] : []));
  return { figures, steps };
};
type AnyQuestion = Pick<Question, 'id' | 'type' | 'figure' | 'feedback_cases' | 'columns'>;
const checksOf = (steps: Steps[]): AnyQuestion[] =>
  steps.flatMap((block) => block.steps.flatMap((step) => (step.check ? [step.check] : [])));

/** What a reader needs for a lesson, as the names of capability declarations. */
export function lessonFeatures(lesson: Lesson): FeatureSet {
  const { figures, steps } = parts(lesson);
  return featuresOf({
    questions: [...lesson.activities.flatMap((activity) => activity.questions), ...checksOf(steps)],
    figures: figures as unknown as FigureSource[],
    steps,
  });
}
export const lessonsOf = (value: McfPackage): Lesson[] =>
  value.kind === 'course'
    ? value.chapters.flatMap((chapter) => chapter.lessons)
    : value.kind === 'module'
      ? value.lessons
      : value.kind === 'lesson'
        ? [value.lesson]
        : [];

/** The union over the lessons and questions of a package. */
export function packageFeatures(value: McfPackage): FeatureSet {
  const sets = lessonsOf(value).map(lessonFeatures);
  if (value.kind === 'question_bank') sets.push(featuresOf({ questions: value.questions }));
  const union = (key: keyof FeatureSet) => [...new Set(sets.flatMap((set) => set[key]))].sort();
  return { question_types: union('question_types'), features: union('features') };
}

const figureFeatures = (figure: Figure) =>
  featuresOf({ figures: [figure as unknown as FigureSource] }).features;

/**
 * The blocks and questions of a lesson that a reader with the given capabilities shows as a
 * fallback, one `MCF_FEATURE_FALLBACK` for each.
 */
export function fallbacksOf(lesson: Lesson, reader: FeatureSet): Diagnostic[] {
  const { figures, steps } = parts(lesson);
  const supports = new Set(reader.features);
  const missing = new Set(
    figures
      .filter((figure) => figureFeatures(figure).some((feature) => !supports.has(feature)))
      .map((figure) => figure.id),
  );
  const found: Diagnostic[] = [];
  const add = (id: string, message: string) =>
    found.push(diagnostic('MCF_FEATURE_FALLBACK', lesson.source, message, 'info', id));
  for (const id of missing) add(id, `Figure "${id}" is shown as its static fallback.`);
  if (!supports.has('steps'))
    for (const block of steps) add(block.id, `Worked example "${block.id}" is printed in full.`);
  for (const question of [
    ...lesson.activities.flatMap((activity) => activity.questions as AnyQuestion[]),
    ...checksOf(steps),
  ]) {
    const records =
      question.type === 'manipulative' ||
      (question.type === 'observation' &&
        question.columns?.some((column) => column.expression !== undefined));
    if (
      !reader.question_types.includes(question.type) ||
      (records && missing.has(question.figure!))
    )
      add(question.id, `Question "${question.id}" cannot be answered here.`);
  }
  return found;
}
