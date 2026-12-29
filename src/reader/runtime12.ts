/**
 * The runtime of compiled MCF 1.2 pages: mounts figures and worked examples over their
 * static form, makes the inputs of the new question types, and evaluates them.
 */
import { evaluateResponse } from '../evaluate.js';
import { escape, inline } from '../html.js';
import {
  INPUT_TYPES,
  mountFigure,
  mountQuestionInput,
  mountSteps,
  type FigureHandle,
  type FigureSource,
  type QuestionInputOptions,
  type QuestionSource,
  type RichRenderer,
  type StepsSource,
} from '../interactive/runtime.js';
import type { Question } from '../model.js';
import type { InteractiveLesson } from '../render12.js';
import type { Runtime } from './player.js';
import type { QuestionDefinition } from './types.js';

const block = document.getElementById('mcf-lessons');
const lessons: Record<string, InteractiveLesson> = block ? JSON.parse(block.textContent!) : {};
const figures = new Map<string, FigureHandle>();
const keyOf = (lesson: string, figure: string) => `${lesson}:${figure}`;

/** Rich strings were rendered and sanitized by the compiler. */
const richOf =
  (lesson: InteractiveLesson): RichRenderer =>
  (target, source, short) => {
    const html = lesson.rich[source] ?? escape(source);
    target.innerHTML = short ? inline(html) : html;
  };

function startFigures(id: string, lesson: InteractiveLesson, scope: ParentNode): void {
  for (const section of scope.querySelectorAll<HTMLElement>('[data-mcf-figure]')) {
    const entry = lesson.figures.find((item) => item.figure.id === section.dataset.mcfFigure);
    if (!entry) continue;
    const handle = mountFigure(section, entry.figure as unknown as FigureSource, {
      renderRich: richOf(lesson),
      resolveAsset: (target) => lesson.assets[target],
      ...(entry.rows ? { datasets: entry.rows } : {}),
    });
    if (handle.interactive) figures.set(keyOf(id, entry.figure.id), handle);
  }
}

function startSteps(id: string, lesson: InteractiveLesson, scope: ParentNode): void {
  for (const section of scope.querySelectorAll<HTMLElement>('[data-mcf-steps]')) {
    const steps = lesson.steps.find((item) => item.id === section.dataset.mcfSteps);
    if (!steps) continue;
    // The checks of the static page move into the steps; the player wires them.
    const checks = new Map(
      [...section.querySelectorAll<HTMLElement>('.question')].map((item) => [
        item.dataset.id,
        item,
      ]),
    );
    mountSteps(section, steps as unknown as StepsSource, {
      renderRich: richOf(lesson),
      renderCheck: (target, question) => {
        const check = checks.get(question.id);
        if (check) target.append(check);
      },
      showFigure: (figure, values) => {
        const handle = figures.get(keyOf(id, figure));
        handle?.setParameters(values);
        handle?.element.scrollIntoView({ block: 'center' });
      },
    });
  }
}

export const runtime12: Runtime = {
  evaluate(lessonId, question, response) {
    const entry = lessons[lessonId]?.figures.find((item) => item.figure.id === question.figure);
    return evaluateResponse(question as unknown as Question, response, {
      ...(entry ? { figure: entry.figure, ...(entry.rows ? { rows: entry.rows } : {}) } : {}),
    });
  },
  mountInput(lessonId, question, target, response, changed) {
    if (!(INPUT_TYPES as readonly string[]).includes(question.type)) return false;
    const figure =
      question.figure === undefined
        ? null
        : (figures.get(keyOf(lessonId, question.figure)) ?? null);
    // The prompt names the input.
    const prompt = target.closest('.question')?.querySelector('.prompt');
    if (prompt) prompt.id ||= `prompt-${lessonId}-${question.id}`;
    mountQuestionInput(target, question as unknown as QuestionSource, {
      ...(prompt ? { labelledBy: prompt.id } : {}),
      renderRich: richOf(lessons[lessonId]!),
      figure,
      ...(response === undefined ? {} : { response: response as QuestionInputOptions['response'] }),
      onChange: (state) => changed(state.response),
    });
    return true;
  },
  checks: (lessonId) => (lessons[lessonId]?.checks ?? []) as unknown as QuestionDefinition[],
  start(lessonId, scope) {
    const lesson = lessons[lessonId];
    if (!lesson) return;
    startFigures(lessonId, lesson, scope);
    startSteps(lessonId, lesson, scope);
  },
};
