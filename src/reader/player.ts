import type { ResponseResult } from '../scoring.js';
import { evaluateEssay } from './essays.js';
import { wireTransfer } from './import-export.js';
import * as questions from './questions.js';
import { refreshProgress } from './progress.js';
import { loadState, saveState } from './storage.js';
import type {
  ActivityDefinition,
  CourseDefinition,
  ProgressState,
  QuestionDefinition,
  CompletionExpression,
  CompletionCondition,
} from './types.js';

declare global {
  interface Window {
    /** Set by pages that do not carry the course in a data block. */
    MCF_COURSE?: CourseDefinition;
  }
}

/** What the runtime of MCF 1.2 adds to the player; pages of older courses do without it. */
export interface Runtime {
  evaluate(lessonId: string, question: QuestionDefinition, response: unknown): ResponseResult;
  /** Mounts the input of a question type that the page has no controls for. */
  mountInput(
    lessonId: string,
    question: QuestionDefinition,
    target: HTMLElement,
    response: unknown,
    changed: (response: unknown) => void,
  ): boolean;
  /** Questions in worked examples. */
  checks(lessonId: string): QuestionDefinition[];
  start(lessonId: string, scope: ParentNode): void;
}
let runtime: Runtime | undefined;

const course =
  window.MCF_COURSE ??
  (JSON.parse(document.getElementById('mcf-course')!.textContent!) as CourseDefinition);
if (location.protocol === 'file:') document.documentElement.classList.add('file-protocol');
const state: ProgressState = loadState(course);
/** Evaluation in the lesson at hand, with the types of 1.2 where the runtime is there. */
const extra: questions.Evaluate = (question, response) =>
  runtime
    ? runtime.evaluate(activeLessonId!, question as unknown as QuestionDefinition, response)
    : { status: response === null ? 'unanswered' : 'pending', fraction: null, feedback: [] };
const responseComplete = (question: QuestionDefinition, response: unknown) =>
  questions.responseComplete(question, response, extra);
const earnedPoints = (question: QuestionDefinition, response: unknown) =>
  questions.earnedPoints(question, response, extra);
const evaluateQuestion = (question: QuestionDefinition, response: unknown) =>
  questions.evaluateQuestion(question, response, extra);
/** Responses that the inputs of the runtime hold, by the element of the question. */
const mounted = new WeakMap<HTMLElement, { response: unknown }>();
const responseFrom = (element: HTMLElement): unknown => {
  const input = mounted.get(element);
  return input ? input.response : questions.responseFrom(element);
};
/** Questions that are judged by completion conditions instead of an answer. */
const byCompletion = (question: QuestionDefinition) =>
  question.type === 'essay' ||
  question.type === 'open_response' ||
  question.evaluation === 'completion';
const lessonId = document.body.dataset.lesson;
const standalone = document.body.dataset.standalone === 'true';
let activeLessonId = lessonId || course.lessons[0]?.id;
let lesson = course.lessons.find((item) => item.id === activeLessonId);
if (standalone) {
  const requested = decodeURIComponent(location.hash.replace(/^#lesson-/, ''));
  if (course.lessons.some((item) => item.id === requested)) activeLessonId = requested;
  lesson = course.lessons.find((item) => item.id === activeLessonId);
  document.querySelectorAll<HTMLElement>('.standalone-lesson').forEach((section) => {
    section.classList.toggle('active', section.dataset.lesson === activeLessonId);
  });
  document.querySelectorAll<HTMLAnchorElement>('.lesson-link').forEach((link) =>
    link.addEventListener('click', () => {
      activeLessonId = link.dataset.lessonId || activeLessonId;
      lesson = course.lessons.find((item) => item.id === activeLessonId);
      document
        .querySelectorAll<HTMLElement>('.standalone-lesson')
        .forEach((section) =>
          section.classList.toggle('active', section.dataset.lesson === activeLessonId),
        );
    }),
  );
  window.addEventListener('hashchange', () => {
    const next = decodeURIComponent(location.hash.replace(/^#lesson-/, ''));
    if (!course.lessons.some((item) => item.id === next)) return;
    activeLessonId = next;
    lesson = course.lessons.find((item) => item.id === activeLessonId);
    document
      .querySelectorAll<HTMLElement>('.standalone-lesson')
      .forEach((section) =>
        section.classList.toggle('active', section.dataset.lesson === activeLessonId),
      );
  });
}
const key = (activity: ActivityDefinition, question?: QuestionDefinition) =>
  `${activeLessonId}:${activity.id}${question ? `:${question.id}` : ''}`;
function persist(): void {
  saveState(course, state);
  updateCompletion();
}
function restore(element: HTMLElement, value: unknown): void {
  if (value === undefined) return;
  element.querySelectorAll<HTMLInputElement>('input').forEach((input) => {
    input.checked = Array.isArray(value)
      ? value.includes(input.value)
      : input.value === String(value);
  });
  const text = element.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    'textarea,input.text-response',
  );
  if (text) text.value = String(value);
  if (element.dataset.type === 'matching' && value && typeof value === 'object')
    element.querySelectorAll<HTMLSelectElement>('select[data-premise]').forEach((select) => {
      select.value = String((value as Record<string, unknown>)[select.dataset.premise!] ?? '');
    });
  if (element.dataset.type === 'ordering' && Array.isArray(value)) {
    const list = element.querySelector('.ordering-list');
    for (const id of value) {
      const item = element.querySelector<HTMLElement>(
        `[data-ordering-item="${CSS.escape(String(id))}"]`,
      );
      if (item) list?.append(item);
    }
  }
}
function shuffled(ids: string[], forbidden?: string[]): string[] {
  const result = [...ids];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  // Never disclose an authored answer just because a random shuffle happened to
  // reproduce it. A deterministic rotation also makes adversarial tests stable.
  if (result.length > 1 && forbidden && result.every((value, index) => value === forbidden[index]))
    result.push(result.shift()!);
  return result;
}
function chooseQuestions(activity: ActivityDefinition): string[] {
  const activityKey = key(activity);
  if (state.questionOrders[activityKey]) return state.questionOrders[activityKey];
  const ids = activity.questions.map((question) => question.id);
  if (activity.randomize) ids.splice(0, ids.length, ...shuffled(ids));
  state.questionOrders[activityKey] = ids.slice(0, activity.question_pool_size ?? ids.length);
  saveState(course, state);
  return state.questionOrders[activityKey];
}
const selectedQuestions = (activity: ActivityDefinition) => {
  const ids = new Set(chooseQuestions(activity));
  return activity.questions.filter((question) => ids.has(question.id));
};
function showFeedback(element: HTMLElement, messages: string[], result?: boolean | null): void {
  const output = element.querySelector<HTMLElement>('.feedback')!;
  output.textContent = messages.join(' ');
  output.className = `feedback ${result === true ? 'correct' : result === false ? 'incorrect' : ''}`;
}
function showResponseFeedback(
  element: HTMLElement,
  question: QuestionDefinition,
  response: unknown,
): void {
  const selected = new Set(Array.isArray(response) ? response : [String(response ?? '')]);
  element.querySelectorAll<HTMLElement>('[data-option-feedback]').forEach((node) => {
    node.classList.toggle('hidden', !selected.has(node.dataset.optionFeedback!));
  });
  const given = questions.evaluate(question, response, extra).feedback;
  const used = new Set(
    question.type === 'matching' ? Object.values((response ?? {}) as Record<string, string>) : [],
  );
  element.querySelectorAll<HTMLElement>('[data-feedback]').forEach((node) => {
    const [kind, name] = node.dataset.feedback!.split(':');
    const shown =
      kind === 'response'
        ? used.has(name)
        : given.includes(
            (kind === 'case'
              ? question.feedback_cases?.[Number(name)]?.feedback
              : question.checks?.[Number(name)]?.feedback) ?? '',
          );
    node.classList.toggle('hidden', !shown);
  });
}
function configureMatching(
  question: QuestionDefinition,
  element: HTMLElement,
  stateKey: string,
): void {
  let order = state.matchingOrders[stateKey];
  const responseIds = (question.responses ?? []).map((item) => item.id);
  if (
    !order ||
    order.length !== responseIds.length ||
    order.some((id) => !responseIds.includes(id))
  ) {
    const answer = question.answer as Record<string, string> | undefined;
    const answerOrder = answer
      ? (question.premises ?? []).map((premise) => answer[premise.id])
      : undefined;
    order = shuffled(responseIds, answerOrder);
    state.matchingOrders[stateKey] = order;
  }
  const labels = new Map(
    [...element.querySelectorAll<HTMLOptionElement>('option[value]:not([value=""])')].map(
      (option) => [option.value, option.textContent ?? option.value],
    ),
  );
  element.querySelectorAll<HTMLSelectElement>('select[data-premise]').forEach((select) => {
    const current = select.value;
    select.replaceChildren(new Option('Choose…', ''));
    for (const id of order) select.add(new Option(labels.get(id) ?? id, id));
    select.value = current;
  });
  const enforceReuse = () => {
    if (question.reuse_responses) return;
    const controls = [...element.querySelectorAll<HTMLSelectElement>('select[data-premise]')];
    const selected = new Set(controls.map((select) => select.value).filter(Boolean));
    for (const select of controls)
      for (const option of [...select.options])
        option.disabled =
          !!option.value && option.value !== select.value && selected.has(option.value);
  };
  element
    .querySelectorAll('select[data-premise]')
    .forEach((select) => select.addEventListener('change', enforceReuse));
  enforceReuse();
}
function configureOrdering(
  question: QuestionDefinition,
  element: HTMLElement,
  stateKey: string,
): void {
  const ids = (question.items ?? []).map((item) => item.id);
  let order = state.orderingOrders[stateKey];
  const answer = Array.isArray(question.answer) ? (question.answer as string[]) : undefined;
  if (!order || order.length !== ids.length || order.some((id) => !ids.includes(id))) {
    order = shuffled(ids, answer);
    state.orderingOrders[stateKey] = order;
  }
  restore(element, order);
  element.querySelectorAll<HTMLButtonElement>('[data-move]').forEach((button) =>
    button.addEventListener('click', () => {
      const item = button.closest<HTMLElement>('[data-ordering-item]');
      const sibling =
        button.dataset.move === 'up'
          ? item?.previousElementSibling
          : item?.nextElementSibling?.nextElementSibling;
      if (item && sibling) item.parentElement?.insertBefore(item, sibling);
      const response = responseFrom(element) as string[];
      state.orderingOrders[stateKey] = response;
      const previous = state.questions[stateKey];
      state.questions[stateKey] = questionState(response, previous, true);
      persist();
      item?.querySelector<HTMLButtonElement>(`[data-move="${button.dataset.move}"]`)?.focus();
    }),
  );
}
function questionState(
  response: unknown,
  previous?: ProgressState['questions'][string],
  attempted = false,
): ProgressState['questions'][string] {
  return {
    response,
    complete: previous?.complete ?? false,
    correct: previous?.correct ?? null,
    attempted: previous?.attempted || attempted,
    checked: previous?.checked ?? false,
    earned: previous?.earned ?? null,
  };
}
function wireQuestion(
  activity: ActivityDefinition,
  question: QuestionDefinition,
  element: HTMLElement,
): void {
  const stateKey = key(activity, question);
  const changed = (response: unknown) => {
    const previous = state.questions[stateKey];
    state.questions[stateKey] = questionState(response, previous, true);
    if (question.type === 'essay' || question.type === 'open_response') {
      const result = evaluateEssay(String(response), question);
      showFeedback(
        element,
        result.feedback.length ? result.feedback : ['Response saved. Completion requirements met.'],
        null,
      );
      if (activity.type === 'assessment') state.questions[stateKey].complete = result.complete;
    }
    persist();
  };
  const saved = state.questions[stateKey]?.response;
  const own: { response: unknown } = { response: saved ?? null };
  const target = element.querySelector<HTMLElement>('.responses');
  if (
    target &&
    runtime?.mountInput(activeLessonId!, question, target, saved, (response) => {
      own.response = response;
      changed(response);
    })
  )
    mounted.set(element, own);
  else restore(element, saved);
  if (question.type === 'matching') configureMatching(question, element, stateKey);
  if (question.type === 'ordering') configureOrdering(question, element, stateKey);
  element
    .querySelector('.hint-button')
    ?.addEventListener('click', () => element.querySelector('.hint')?.classList.toggle('hidden'));
  if (!mounted.has(element))
    element
      .querySelectorAll('input,textarea,select')
      .forEach((control) =>
        control.addEventListener('input', () => changed(responseFrom(element))),
      );
  if (activity.type !== 'assessment')
    element.querySelector('.check-button')?.addEventListener('click', () => {
      const response = responseFrom(element);
      const judged = questions.evaluate(question, response, extra);
      if (judged.status === 'invalid') {
        // The learner is told what is wrong; it does not count as an attempt.
        showFeedback(element, [judged.message ?? 'This response cannot be read.'], null);
        return;
      }
      const nonObjective = question.evaluation === 'manual' || question.evaluation === 'ungraded';
      const result = nonObjective
        ? {
            complete: responseComplete(question, response),
            correct: null,
            feedback: responseComplete(question, response)
              ? [
                  question.evaluation === 'manual'
                    ? 'Response submitted. Manual review is pending.'
                    : 'Ungraded response saved.',
                ]
              : ['Add a response first.'],
          }
        : questions.completion(
            question,
            response,
            activity.type === 'practice' && question.evaluation !== 'completion',
            extra,
          );
      state.questions[stateKey] = {
        response,
        complete: result.complete,
        correct: result.correct,
        attempted: true,
        checked: true,
        earned: result.correct === null ? null : earnedPoints(question, response),
      };
      if (byCompletion(question) && !nonObjective)
        showFeedback(
          element,
          result.feedback.length
            ? result.feedback
            : ['Response saved. Completion requirements met.'],
          null,
        );
      else if (!responseComplete(question, response)) showFeedback(element, result.feedback, null);
      else if (nonObjective) showFeedback(element, result.feedback, null);
      else
        showFeedback(
          element,
          [
            result.correct
              ? 'Correct — nicely done.'
              : judged.status === 'partial'
                ? `Partly right: ${Math.round(judged.fraction! * 100)}%. Try again.`
                : 'Not quite. Try again.',
          ],
          result.correct,
        );
      showResponseFeedback(element, question, response);
      element.querySelector('.explanation')?.classList.remove('hidden');
      persist();
    });
}
/** Points that a person must still award: they count as available, and nothing has passed yet. */
const pendingPoints = (question: QuestionDefinition, response: unknown): boolean =>
  (question.evaluation === 'manual' ||
    (question.type === 'essay' && question.evaluation === undefined)) &&
  question.points > 0 &&
  (question.required || responseComplete(question, response));

function submitAssessment(activity: ActivityDefinition, container: HTMLElement): void {
  const selected = selectedQuestions(activity),
    unmet = selected.filter((question) => {
      if (!question.required) return false;
      const response = state.questions[key(activity, question)]?.response;
      return byCompletion(question) && question.evaluation !== 'manual'
        ? !questions.completion(question, response, false, extra).complete
        : !responseComplete(question, response);
    });
  if (unmet.length) {
    container.querySelector<HTMLElement>('.assessment-result')!.textContent =
      `Complete all required questions before submitting: ${unmet.map((question) => question.id).join(', ')}.`;
    return;
  }
  let earned = 0,
    possible = 0;
  for (const question of selected) {
    const itemKey = key(activity, question),
      response = state.questions[itemKey]?.response;
    if (pendingPoints(question, response)) possible += question.points;
    if (question.evaluation === 'manual' || question.evaluation === 'ungraded') {
      state.questions[itemKey] = {
        response,
        complete: responseComplete(question, response),
        correct: null,
        attempted: true,
        checked: false,
        earned: null,
      };
    } else if (byCompletion(question)) {
      state.questions[itemKey] = {
        response,
        complete: questions.completion(question, response, false, extra).complete,
        correct: null,
        attempted: true,
        checked: false,
        earned: null,
      };
    } else {
      const correct = evaluateQuestion(question, response);
      if (question.points > 0 && (question.required || responseComplete(question, response))) {
        possible += question.points;
        earned += earnedPoints(question, response);
      }
      state.questions[itemKey] = {
        response,
        complete: responseComplete(question, response),
        correct,
        attempted: true,
        checked: true,
        earned: earnedPoints(question, response),
      };
    }
    container
      .querySelector(`[data-id="${CSS.escape(question.id)}"] .explanation`)
      ?.classList.remove('hidden');
    showResponseFeedback(
      container.querySelector<HTMLElement>(`[data-id="${CSS.escape(question.id)}"]`)!,
      question,
      response,
    );
  }
  const pendingManual = selected.some((question) =>
    pendingPoints(question, state.questions[key(activity, question)]?.response),
  );
  const score = possible ? earned / possible : 0,
    passed =
      pendingManual || activity.passing_score === undefined
        ? null
        : score >= activity.passing_score;
  state.assessments[key(activity)] = {
    submitted: true,
    score,
    possible,
    passed,
    pendingManual,
  };
  container.querySelector<HTMLElement>('.assessment-result')!.textContent =
    `${pendingManual ? 'Provisional automatic score' : 'Submitted score'}: ${earned}/${possible} (${Math.round(score * 100)}%). ${pendingManual ? 'Manual review pending.' : passed === null ? 'Submission complete.' : passed ? 'Passed.' : 'Not passed.'}`;
  persist();
}
function findQuestion(
  id: string,
): { activity: ActivityDefinition; question: QuestionDefinition } | undefined {
  for (const activity of lesson?.activities ?? []) {
    const question = activity.questions.find((item) => item.id === id);
    if (question) return { activity, question };
  }
}
/** The larger of the thresholds that are defined, and 1 when none is (Section 17). */
function passed(
  activity: ActivityDefinition,
  question: QuestionDefinition | undefined,
  minimum: number | undefined,
): boolean {
  if (question) {
    const answered = state.questions[key(activity, question)];
    const { fraction } = questions.evaluate(question, answered?.response, extra);
    return !!answered?.checked && fraction !== null && fraction >= (minimum ?? 1);
  }
  const threshold = Math.max(minimum ?? -1, activity.passing_score ?? -1);
  const needed = threshold < 0 ? 1 : threshold;
  if (activity.type === 'assessment') {
    const result = state.assessments[key(activity)];
    return (
      !!result?.submitted && !result.pendingManual && result.possible > 0 && result.score >= needed
    );
  }
  const selected = selectedQuestions(activity);
  if (selected.some((item) => pendingPoints(item, state.questions[key(activity, item)]?.response)))
    return false;
  const scored = selected.filter(
    (item) => (item.evaluation ?? 'automatic') === 'automatic' && item.points > 0,
  );
  const earned = scored.map((item) => state.questions[key(activity, item)]?.earned ?? 0);
  const possible = scored.reduce((sum, item) => sum + item.points, 0);
  return possible > 0 && earned.reduce((sum, value) => sum + value, 0) / possible >= needed;
}
function conditionMet(condition: CompletionCondition): boolean {
  const activity = condition.activity
    ? lesson?.activities?.find((item) => item.id === condition.activity)
    : condition.question
      ? findQuestion(condition.question)?.activity
      : undefined;
  const question = condition.question ? findQuestion(condition.question)?.question : undefined;
  if (!activity) return false;
  const activityKey = key(activity);
  const questionKey = question ? key(activity, question) : undefined;
  const questionStateValue = questionKey ? state.questions[questionKey] : undefined;
  const assessment = state.assessments[activityKey];
  switch (condition.requirement) {
    case 'viewed':
      return !!document.querySelector(`[data-activity="${CSS.escape(activity.id)}"]`);
    case 'attempted':
      return question
        ? !!questionStateValue?.attempted
        : activity.questions.some((item) => state.questions[key(activity, item)]?.attempted);
    case 'answered':
      return question
        ? responseComplete(question, questionStateValue?.response)
        : activity.questions
            .filter((item) => item.required)
            .every((item) =>
              responseComplete(item, state.questions[key(activity, item)]?.response),
            );
    case 'submitted':
      return activity.type === 'assignment'
        ? !!state.questions[`${activityKey}:submission`]?.complete
        : !!assessment?.submitted;
    case 'passed':
      return passed(activity, question, condition.minimum_score);
    case 'manually_marked_complete':
      return !!state.manualCompletions[questionKey ?? activityKey];
  }
}
function expressionMet(expression: CompletionExpression, depth = 1): boolean {
  if (depth > 8) return false;
  const entries = expression.all ?? expression.any;
  if (!entries?.length) return false;
  const values = entries.map((entry) =>
    'requirement' in entry
      ? conditionMet(entry)
      : expressionMet(entry as CompletionExpression, depth + 1),
  );
  return expression.any ? values.some(Boolean) : values.every(Boolean);
}
function fallbackActivityComplete(activity: ActivityDefinition): boolean {
  const activityKey = key(activity);
  const required = selectedQuestions(activity).filter((question) => question.required);
  if (activity.type === 'notes') return !!state.manualCompletions[activityKey];
  if (activity.type === 'assessment') {
    const assessment = state.assessments[activityKey];
    return activity.passing_score === undefined
      ? !!assessment?.submitted
      : assessment?.submitted === true && assessment.passed === true;
  }
  if (activity.type === 'assignment')
    return !!state.questions[`${activityKey}:submission`]?.complete;
  if (activity.evaluation === 'manual')
    return required.every((question) => state.questions[key(activity, question)]?.attempted);
  if (activity.evaluation === 'completion')
    return required.every((question) => state.questions[key(activity, question)]?.complete);
  if (activity.evaluation === 'ungraded')
    return (
      !!state.manualCompletions[activityKey] ||
      required.every((question) =>
        responseComplete(question, state.questions[key(activity, question)]?.response),
      )
    );
  return required.every((question) => {
    const item = state.questions[key(activity, question)];
    return item?.checked && responseComplete(question, item.response);
  });
}
function wireAssignment(activity: ActivityDefinition, element: HTMLElement): void {
  const stateKey = `${key(activity)}:submission`;
  const existing = state.questions[stateKey]?.response as
    | { text?: string; url?: string; files?: Array<{ name: string; size: number; type: string }> }
    | undefined;
  const text = element.querySelector<HTMLTextAreaElement>('[data-assignment-text]');
  const url = element.querySelector<HTMLInputElement>('[data-assignment-url]');
  if (text) text.value = existing?.text ?? '';
  if (url) url.value = existing?.url ?? '';
  element.querySelector('.assignment-submit')?.addEventListener('click', () => {
    const files = [
      ...(element.querySelector<HTMLInputElement>('[data-assignment-files]')?.files ?? []),
    ].map((file) => ({ name: file.name, size: file.size, type: file.type }));
    const response = { text: text?.value.trim(), url: url?.value.trim(), files };
    const modes = activity.submission?.modes ?? [];
    const validUrl =
      !response.url ||
      (() => {
        try {
          return ['http:', 'https:'].includes(new URL(response.url).protocol);
        } catch {
          return false;
        }
      })();
    const minimum = activity.submission?.minimum_files ?? 0;
    const maximum = activity.submission?.maximum_files ?? Infinity;
    const complete =
      validUrl &&
      files.length >= minimum &&
      files.length <= maximum &&
      ((modes.includes('text') && !!response.text) ||
        (modes.includes('url') && !!response.url) ||
        (modes.includes('file') && files.length > 0));
    state.questions[stateKey] = {
      response,
      complete,
      correct: null,
      attempted: true,
      checked: false,
      earned: null,
    };
    element.querySelector<HTMLElement>('.assignment-result')!.textContent = complete
      ? 'Submitted locally. Manual or host-platform review remains pending.'
      : 'Add a valid declared response and satisfy the file requirements before submitting.';
    persist();
  });
}
function updateCompletion(): void {
  if (lesson && activeLessonId) {
    for (const activity of lesson.activities ?? []) {
      const complete = fallbackActivityComplete(activity);
      state.activities[key(activity)] = complete;
      document
        .querySelector(`[data-activity="${CSS.escape(activity.id)}"]`)
        ?.classList.toggle('complete', complete);
    }
    state.lessons[activeLessonId] = lesson.completion
      ? expressionMet(lesson.completion)
      : (lesson.activities ?? []).every((activity) => state.activities[key(activity)]);
  }
  refreshProgress(course, state);
  saveState(course, state);
}
function initializeActivities(scope: ParentNode, lessonId: string): void {
  const previousId = activeLessonId,
    previousLesson = lesson;
  activeLessonId = lessonId;
  lesson = course.lessons.find((item) => item.id === lessonId);
  if (!lesson) return;
  runtime?.start(lessonId, scope);
  for (const activityElement of scope.querySelectorAll<HTMLElement>('.activity')) {
    const activity = lesson?.activities?.find(
      (item) => item.id === activityElement.dataset.activity,
    );
    if (!activity) continue;
    const order = chooseQuestions(activity),
      container = activityElement.querySelector('.questions');
    for (const id of order) {
      const element = activityElement.querySelector<HTMLElement>(
        `.question[data-id="${CSS.escape(id)}"]`,
      );
      if (element) {
        // Authored order stays in the text; only a changed order or selection moves questions.
        if (activity.randomize) container?.append(element);
        wireQuestion(
          activity,
          activity.questions.find((item) => item.id === id)!,
          element,
        );
      }
    }
    activityElement.querySelectorAll<HTMLElement>('.question').forEach((element) => {
      if (element.closest('[data-mcf-steps]')) {
        // Checks are formative: they are answered here and count nowhere.
        const check = runtime?.checks(lessonId).find((item) => item.id === element.dataset.id);
        if (check) wireQuestion({ ...activity, type: 'notes' }, check, element);
      } else if (!order.includes(element.dataset.id!)) element.remove();
    });
    activityElement.querySelector('.notes-complete')?.addEventListener('click', () => {
      state.manualCompletions[key(activity)] = true;
      persist();
    });
    if (activity.type === 'assignment') wireAssignment(activity, activityElement);
    activityElement
      .querySelector('.assessment-submit')
      ?.addEventListener('click', () => submitAssessment(activity, activityElement));
    const submitted = state.assessments[key(activity)];
    if (submitted)
      activityElement.querySelector<HTMLElement>('.assessment-result')!.textContent =
        `Previously submitted: ${Math.round(submitted.score * 100)}%. ${submitted.passed === null ? '' : submitted.passed ? 'Passed.' : 'Not passed.'}`;
  }
  activeLessonId = previousId;
  lesson = previousLesson;
}
/** Start the player. Pages that need the runtime of MCF 1.2 pass it. */
export function startPlayer(extension?: Runtime): void {
  runtime = extension;
  if (standalone)
    for (const section of document.querySelectorAll<HTMLElement>('.standalone-lesson')) {
      const id = section.dataset.lesson;
      if (id) initializeActivities(section, id);
    }
  else if (activeLessonId) initializeActivities(document, activeLessonId);
  wireTransfer(course, () => state);
  updateCompletion();
}
