/**
 * What MCF 1.2-rc.1 adds to validation: figures, worked examples, and the new questions
 * (Sections 28 to 31, 35, and 37). Loaded only for packages that declare 1.2.
 */
import {
  checksHold,
  entryValue,
  equivalent,
  evaluateResponse,
  matchingEntries,
  sample,
} from './evaluate.js';
import { compile, ExpressionError, parseExpression, scopeFrom } from './interactive/expression.js';
import { LIMITS } from './interactive/limits.js';
import {
  acceptsValue,
  DatasetError,
  FigureProgram,
  gridSteps,
  isSettable,
  parseCsv,
} from './interactive/model.js';
import type {
  AxisSource,
  FigureSource,
  MarkSource,
  ParameterSource,
  StepsSource,
} from './interactive/types.js';
import type { Block, Figure, Question, Steps } from './model.js';
import {
  duplicate,
  extensions,
  packageFile,
  packageText,
  parseQuestion11,
  relativeOnly,
  report,
  richReferences,
  shape,
  shapeFaults,
  type Context,
  type Reporter,
} from './parser11.js';
import {
  figureFields as richOfFigure,
  figureFiles,
  questionFields,
  stepsFields,
} from './references.js';
import { object, parseYaml, type Data, type YamlPath } from './yaml-profile.js';

export { schemas } from './schemas12.js';

const LIMIT = 'MCF_FIGURE_LIMIT_EXCEEDED';
const FIELDS = 'MCF_FIGURE_FIELDS_INVALID';
const UNRESOLVED = 'MCF_FIGURE_REFERENCE_UNRESOLVED';
const QUESTION = 'MCF_QUESTION_FIELDS_INVALID';

/** A figure of the lesson, as far as it is sound. */
interface KnownFigure {
  /** Set when the shape is right. */
  source?: FigureSource;
  /** Set when all expressions are right as well. */
  program?: FigureProgram;
  /** No fault at all. */
  sound: boolean;
}
type FigureBlock = Extract<Block, { kind: 'figure' | 'steps' }>;
export interface LessonBlocks {
  /** IDs of the questions in `check` fields. */
  checkIds: string[];
  read(info: string, content: string, line: number): FigureBlock | undefined;
  /** Check what needs the whole lesson: files, references, expressions, and evaluation. */
  finish(questions: Array<{ question: Question; to: Reporter }>): Promise<void>;
}

const count = (to: Reporter, list: unknown, limit: number, what: string, at: YamlPath) => {
  if (Array.isArray(list) && list.length > limit)
    report(to, LIMIT, `There are ${list.length} ${what}; at most ${limit} are allowed.`, at);
};
const ids = (list: ReadonlyArray<{ id?: string }> | undefined) =>
  (list ?? []).flatMap((item) => (item.id === undefined ? [] : [item.id]));

export function lessonBlocks(ctx: Context, file: string): LessonBlocks {
  const figures = new Map<string, KnownFigure>();
  // Steps and questions may name a figure that stands later in the lesson.
  const figureTasks: Array<() => Promise<void>> = [];
  const stepsTasks: Array<() => Promise<void>> = [];
  const checks: Array<{ question: Question; to: Reporter }> = [];
  const checkIds: string[] = [];
  const blockIds = new Set<string>();
  let blocks = 0;
  /** A figure whose ID cannot be known; references to unknown figures may mean it. */
  let unreadable = false;

  const register = (to: Reporter, value: Data, kind: string): boolean => {
    const id = String(value.id);
    if (blockIds.has(id)) {
      report(to, 'MCF_ID_DUPLICATE', `Another figure or steps block has the ID "${id}".`, ['id']);
      return false;
    }
    blockIds.add(id);
    if (kind === 'mcf-figure') figures.set(id, { sound: false });
    return true;
  };

  const read: LessonBlocks['read'] = (info, content, line) => {
    const isFigure = info === 'mcf-figure';
    const code = isFigure ? 'MCF_FIGURE_YAML_INVALID' : 'MCF_STEPS_INVALID';
    const plain: Reporter = { ctx, file, yaml: { locate: () => ({ line }) } };
    if (++blocks === LIMITS.blocks_per_lesson + 1)
      report(plain, LIMIT, `A lesson has at most ${LIMITS.blocks_per_lesson} figures and steps.`);
    if (new TextEncoder().encode(content).length > LIMITS.fence_bytes) {
      report(plain, LIMIT, `The fence is larger than ${LIMITS.fence_bytes} bytes.`);
      unreadable ||= isFigure;
      return;
    }
    const yaml = parseYaml(content, file, ctx.issues, code, {
      strictScalars: true,
      duplicateCode: code,
      lineOffset: line - 1,
    });
    const value = object(yaml.value);
    if (!value) {
      if (yaml.valid) report(plain, code, `A ${info} fence must be one YAML mapping.`);
      unreadable ||= isFigure;
      return;
    }
    const to: Reporter = { ctx, file, yaml };
    if (typeof value.id === 'string') to.objectId = value.id;
    if (isFigure) {
      if (!figureShape(to, value)) {
        // The ID stays known, so that a reference to this figure is not a second fault.
        if (typeof value.id === 'string' && value.id && !blockIds.has(value.id)) {
          blockIds.add(value.id);
          figures.set(value.id, { sound: false });
        } else unreadable = true;
        return;
      }
      const figure = value as unknown as Figure & FigureSource;
      const unique = register(to, value, info);
      figureTasks.push(async () => {
        const known = await figureRules(to, figure);
        if (unique) figures.set(figure.id, known);
      });
      return { kind: 'figure', figure };
    }
    // A fault of shape ends the work on a block, its checks included.
    if (!stepsShape(to, value)) return;
    const steps = value as unknown as Steps & StepsSource;
    steps.steps.forEach(({ check }, index) => {
      if (!check) return;
      const question = parseQuestion11(check, { ...to, at: ['steps', index, 'check'] });
      if (typeof check.id === 'string') checkIds.push(check.id);
      if (question)
        checks.push({
          question,
          to: { ...to, at: ['steps', index, 'check'], objectId: question.id },
        });
    });
    register(to, value, info);
    duplicate(to, 'MCF_ID_DUPLICATE', ids(steps.steps), 'Step ID', ['steps']);
    stepsTasks.push(async () => {
      await richReferences(to, stepsFields(steps));
      steps.steps.forEach((step, index) => {
        if (!step.figure) return;
        const at = ['steps', index, 'figure'];
        const known = figures.get(step.figure.id);
        if (!known) missingFigure(to, step.figure.id, [...at, 'id']);
        else if (known.source) setValues(to, known.source, step.figure.set, [...at, 'set']);
      });
    });
    return { kind: 'steps', steps };
  };

  const missingFigure = (to: Reporter, id: string, at: YamlPath) => {
    if (!unreadable) report(to, UNRESOLVED, `The lesson has no figure "${id}".`, at);
  };

  return {
    checkIds,
    read,
    async finish(questions) {
      for (const check of figureTasks) await check();
      for (const check of stepsTasks) await check();
      for (const { question, to } of [...questions, ...checks]) {
        if (ctx.faulty.has(question)) continue;
        const before = ctx.issues.length;
        const known = question.figure === undefined ? undefined : figures.get(question.figure);
        if (question.figure !== undefined && !known) missingFigure(to, question.figure, ['figure']);
        await questionRules(to, question, known, before);
      }
    },
  };
}

/** A question of a bank belongs to no lesson, so it has no figure. */
export async function bankQuestion(to: Reporter, question: Question): Promise<void> {
  if (to.ctx.faulty.has(question)) return;
  const before = to.ctx.issues.length;
  if (question.figure !== undefined)
    report(to, UNRESOLVED, 'A question in a bank cannot use a figure.', ['figure']);
  await questionRules(to, question, undefined, before);
}

// ------------------------------------------------------------------------------- shape

const VIEW_TYPES = new Set(['plot', 'diagram', 'space', 'flow', 'timeline', 'circuit', 'table']);
const PLANE_MARKS = new Set(
  (
    'function parametric area contour vector_field data trajectory point segment arrow line polyline ' +
    'polygon circle ellipse arc rectangle angle text image'
  ).split(' '),
);
const SPACE_MARKS = new Set('surface curve trajectory point segment arrow polygon text'.split(' '));
const list = (value: unknown): Data[] =>
  Array.isArray(value) ? value.map((item) => object(item) ?? {}) : [];

/** Stages 2 and 3 of Section 37.1. Returns whether the figure has the right shape. */
function figureShape(to: Reporter, figure: Data): boolean {
  const before = to.ctx.issues.length;
  const sound = () => to.ctx.issues.length === before;
  list(figure.views).forEach((view, index) => {
    const at = ['views', index];
    if (typeof view.type !== 'string') return;
    if (!VIEW_TYPES.has(view.type)) {
      report(to, 'MCF_FIGURE_VIEW_UNSUPPORTED', `Unknown view type "${view.type}".`, [
        ...at,
        'type',
      ]);
      return;
    }
    const marks =
      view.type === 'space'
        ? SPACE_MARKS
        : ['plot', 'diagram'].includes(view.type)
          ? PLANE_MARKS
          : undefined;
    if (marks)
      list(view.marks).forEach((mark, k) => {
        if (typeof mark.type === 'string' && !marks.has(mark.type))
          report(
            to,
            'MCF_FIGURE_VIEW_UNSUPPORTED',
            `A ${view.type} view has no mark type "${mark.type}".`,
            [...at, 'marks', k, 'type'],
          );
      });
  });
  if (!sound()) return false;
  figureCounts(to, figure);
  const refused = shapeFaults(to, FIELDS, figure, 'figure').map((error) => error.path);
  figureFields(to, figure, refused);
  if (!sound()) return false;
  // An optional extension leaves a note, which is no fault.
  return extensions(to, figure.extensions);
}

/** Too many items of any kind, also when the figure has other faults. */
function figureCounts(to: Reporter, figure: Data): void {
  const model = object(figure.model);
  const names = ['parameters', 'definitions', 'datasets', 'observations', 'views'] as const;
  for (const name of names) count(to, figure[name], LIMITS[name], name, [name]);
  count(to, model?.state, LIMITS.states, 'states', ['model', 'state']);
  list(figure.parameters).forEach((parameter, i) =>
    count(to, parameter.choices, LIMITS.choices, 'choices', ['parameters', i, 'choices']),
  );
  let rows = 0;
  list(figure.datasets).forEach((dataset, i) => {
    count(to, dataset.columns, LIMITS.dataset_columns, 'columns', ['datasets', i, 'columns']);
    if (Array.isArray(dataset.rows)) rows += dataset.rows.length;
  });
  if (rows > LIMITS.dataset_rows)
    report(to, LIMIT, `The datasets have more than ${LIMITS.dataset_rows} rows.`, ['datasets']);
  list(figure.views).forEach((view, i) => {
    const at = ['views', i];
    count(to, view.marks, LIMITS.marks, 'marks', [...at, 'marks']);
    list(view.marks).forEach((mark, k) =>
      count(to, mark.points, LIMITS.points, 'points', [...at, 'marks', k, 'points']),
    );
    count(to, view.nodes, LIMITS.flow_nodes, 'nodes', [...at, 'nodes']);
    count(to, view.edges, LIMITS.flow_edges, 'edges', [...at, 'edges']);
    count(to, view.events, LIMITS.timeline_events, 'events', [...at, 'events']);
    count(to, view.components, LIMITS.circuit_components, 'components', [...at, 'components']);
    if (view.type === 'table')
      count(to, view.columns, LIMITS.table_columns, 'columns', [...at, 'columns']);
    if (view.type === 'plot')
      for (const name of ['x', 'y']) {
        const { ticks, minimum, maximum } = object(view[name]) ?? {};
        count(to, ticks, LIMITS.axis_ticks, 'ticks', [...at, name, 'ticks']);
        // The length of the list, or how often the spacing fits.
        const spaces = (Number(maximum) - Number(minimum)) / Number(ticks);
        if (typeof ticks === 'number' && ticks > 0 && spaces > LIMITS.axis_ticks)
          report(to, LIMIT, `An axis has at most ${LIMITS.axis_ticks} ticks.`, [
            ...at,
            name,
            'ticks',
          ]);
      }
  });
}

/**
 * Rules between the fields of a figure that a schema cannot express, for every part that the
 * schema accepted: `refused` has the paths of its faults.
 */
function figureFields(to: Reporter, data: Data, refused: YamlPath[]): void {
  const invalid = (message: string, at: YamlPath) => report(to, FIELDS, message, at);
  const figure = data as unknown as FigureSource;
  const accepted = (...path: YamlPath) =>
    !refused.some(
      (fault) => fault.length && path.every((key, i) => i >= fault.length || fault[i] === key),
    );
  /** Calls `visit` for the parts of a list that have the right shape. */
  const each = <T>(name: string, visit: (item: T, index: number) => void) => {
    if (Array.isArray(data[name]))
      data[name].forEach((item, i) => accepted(name, i) && visit(item as T, i));
  };
  const parameters = new Map<unknown, ParameterSource | undefined>(
    list(data.parameters).map((item) => [item.id, undefined]),
  );
  each<ParameterSource>('parameters', (parameter) => parameters.set(parameter.id, parameter));
  each<ParameterSource>('parameters', (parameter, i) => {
    const at = ['parameters', i];
    const { minimum, maximum, step } = parameter;
    if (parameter.type === 'choice') {
      const values = parameter.choices!.map((choice) => choice.value);
      if (new Set(values).size !== values.length) invalid('Two choices have one value.', at);
    } else if (parameter.type !== 'boolean') {
      if (minimum! >= maximum!) return invalid('minimum must be below maximum.', at);
      if (step !== undefined && step > maximum! - minimum!)
        invalid('step is larger than the range.', [...at, 'step']);
    }
    if (!acceptsValue(parameter, parameter.value))
      invalid('value is not within the range or among the choices.', [...at, 'value']);
  });
  if ('model' in data) {
    const reserved = (items: unknown, code: string, at: YamlPath) =>
      list(items).forEach((item, i) => {
        if (item.id === 't')
          report(to, code, '"t" is the time of the model and cannot be declared.', [
            ...at,
            i,
            'id',
          ]);
      });
    reserved(data.parameters, FIELDS, ['parameters']);
    reserved(data.definitions, FIELDS, ['definitions']);
    reserved(data.datasets, 'MCF_DATASET_INVALID', ['datasets']);
    reserved(object(data.model)?.state, 'MCF_MODEL_INVALID', ['model', 'state']);
  }
  if (object(figure.model)?.time && accepted('model', 'time')) {
    const { time } = figure.model!;
    const at = ['model', 'time'];
    if (Math.round(time.end / time.step) > LIMITS.time_steps)
      report(to, LIMIT, `A run has at most ${LIMITS.time_steps} steps.`, at);
    else if (gridSteps(time) === null)
      report(to, 'MCF_MODEL_INVALID', 'end is not a whole number of steps.', at);
    if (time.cursor !== undefined && time.cursor > time.end)
      report(to, 'MCF_MODEL_INVALID', 'cursor is after end.', [...at, 'cursor']);
  }
  each<NonNullable<FigureSource['datasets']>[number]>('datasets', (dataset, i) =>
    dataset.rows?.forEach((row, r) => {
      if (row.length !== dataset.columns.length)
        report(to, 'MCF_DATASET_INVALID', `Row ${r + 1} needs one entry per column.`, [
          'datasets',
          i,
          'rows',
          r,
        ]);
    }),
  );
  each<FigureSource['views'][number]>('views', (view, i) => {
    const at = ['views', i];
    const axis = (name: 'x' | 'y' | 'z', value: AxisSource) => {
      if (value.minimum >= value.maximum) invalid('minimum must be below maximum.', [...at, name]);
    };
    if (view.type === 'plot' || view.type === 'space') {
      axis('x', view.x);
      axis('y', view.y);
      if (view.type === 'space') axis('z', view.z);
    } else if (view.type === 'diagram') {
      for (const name of ['x', 'y'] as const)
        if (view.extent[name][0] >= view.extent[name][1])
          invalid('The first number must be below the second.', [...at, 'extent', name]);
    } else if (view.type === 'timeline')
      view.events.forEach((event, k) => {
        if (event.range && event.range.from >= event.range.to)
          invalid('from must be before to.', [...at, 'events', k, 'range']);
      });
    else if (view.type === 'circuit')
      view.components.forEach(({ from, to: end }, k) => {
        if (from && end && Number(from[0] !== end[0]) + Number(from[1] !== end[1]) !== 1)
          invalid('from and to must differ in exactly one coordinate.', [...at, 'components', k]);
      });
    if ('marks' in view) {
      const log = view.type === 'plot' && (view.x.scale === 'log' || view.y.scale === 'log');
      view.marks.forEach((mark, k) =>
        markFields(to, 'model' in data, parameters, mark, log, [...at, 'marks', k]),
      );
    }
  });
  const table = accepted('fallback') ? figure.fallback?.table : undefined;
  table?.rows.forEach((row, r) => {
    if (row.length !== table.columns.length)
      invalid(`Row ${r + 1} needs one cell per column.`, ['fallback', 'table', 'rows', r]);
  });
}

function markFields(
  to: Reporter,
  model: boolean,
  /** The parameters by name; undefined for one that has the wrong shape. */
  parameters: ReadonlyMap<unknown, ParameterSource | undefined>,
  mark: MarkSource,
  log: boolean,
  at: YamlPath,
): void {
  if (mark.type === 'trajectory' && !model) report(to, FIELDS, 'A trajectory needs a model.', at);
  if ((mark.type === 'contour' || mark.type === 'vector_field') && log)
    report(to, FIELDS, `A ${mark.type} needs linear axes.`, at);
  if (mark.levels?.some((level, i, levels) => i > 0 && level <= levels[i - 1]!))
    report(to, FIELDS, 'levels must increase.', [...at, 'levels']);
  for (const name of mark.drag ?? []) {
    const id = typeof mark[name] === 'string' ? mark[name].trim() : undefined;
    const parameter = parameters.get(id);
    if (!parameter && parameters.has(id)) continue;
    if (!parameter || (parameter.type ?? 'number') !== 'number')
      report(to, FIELDS, `To drag ${name}, it must be the name of a number parameter.`, [
        ...at,
        name,
      ]);
  }
}

/** Stage 3 for a steps block. Returns whether it has the right shape. */
function stepsShape(to: Reporter, steps: Data): boolean {
  const before = to.ctx.issues.length;
  count(to, steps.steps, LIMITS.steps, 'steps', ['steps']);
  shape(to, 'MCF_STEPS_INVALID', steps, 'steps');
  return to.ctx.issues.length === before && extensions(to, steps.extensions);
}

// ------------------------------------------------------- figures: references, evaluation

/** Stages 4 to 6 of Section 37.1. */
async function figureRules(to: Reporter, figure: FigureSource): Promise<KnownFigure> {
  const { ctx } = to;
  const before = ctx.issues.length;
  const sound = () => ctx.issues.length === before;
  const unique = (list: string[], label: string, at: YamlPath) =>
    duplicate(to, 'MCF_ID_DUPLICATE', list, label, at);
  unique(
    [
      ...ids(figure.parameters),
      ...ids(figure.definitions),
      ...ids(figure.datasets),
      ...ids(figure.model?.state),
    ],
    'The name',
    [],
  );
  const repeated = !sound();
  unique(ids(figure.views), 'View ID', ['views']);
  figure.views.forEach((view, i) => {
    const at = ['views', i];
    if ('marks' in view) unique(ids(view.marks), 'Mark ID', [...at, 'marks']);
    else if (view.type === 'timeline') unique(ids(view.events), 'Event ID', [...at, 'events']);
    else if (view.type === 'circuit')
      unique(ids(view.components), 'Component ID', [...at, 'components']);
    else if (view.type === 'flow') {
      unique(ids(view.nodes), 'Node ID', [...at, 'nodes']);
      view.edges.forEach((edge, k) => {
        for (const end of ['from', 'to'] as const)
          if (!view.nodes.some((node) => node.id === edge[end]))
            report(to, UNRESOLVED, `The view has no node "${edge[end]}".`, [
              ...at,
              'edges',
              k,
              end,
            ]);
      });
    }
  });
  await richReferences(to, richOfFigure(figure));
  const rows = await figureData(to, figure);
  const program = new FigureProgram(figure, { rows });
  // While a name is repeated, no definition is read, so an observation may name any of them.
  const unread = new Set(
    repeated ? figure.definitions?.filter((item) => !item.arguments).map((item) => item.id) : [],
  );
  const references = program.problems.filter(
    ({ code, path }) =>
      code === UNRESOLVED &&
      !(
        path[0] === 'observations' && unread.has(figure.observations![path[1] as number] as string)
      ),
  );
  if (references.length || !sound()) {
    for (const problem of references) report(to, problem.code, problem.message, problem.path);
    return { source: figure, sound: false };
  }
  for (const problem of program.problems) report(to, problem.code, problem.message, problem.path);
  if (!sound()) return { source: figure, sound: false };
  for (const problem of program.checkInitial())
    report(to, problem.code, problem.message, problem.path);
  return { source: figure, program, sound: sound() };
}

/** Check the files of a figure and read its CSV datasets. */
async function figureData(
  to: Reporter,
  figure: FigureSource,
): Promise<Record<string, (number | null)[][]>> {
  const { ctx } = to;
  const target = (value: string): string | undefined => {
    if (!value.startsWith('asset:')) return value;
    const asset = ctx.assets.find((item) => item.id === value.slice(6));
    if (!asset) report(to, 'MCF_ASSET_REFERENCE_UNRESOLVED', `Unknown asset "${value.slice(6)}".`);
    return asset?.source;
  };
  const datasets = (figure.datasets ?? []).filter((dataset) => dataset.source !== undefined);
  for (const value of figureFiles(figure as unknown as Figure)) {
    if (datasets.some((dataset) => dataset.source === value)) continue;
    const file = target(value);
    if (file) await packageFile(to, file);
  }
  const rows: Record<string, (number | null)[][]> = {};
  let total = (figure.datasets ?? []).reduce((sum, item) => sum + (item.rows?.length ?? 0), 0);
  for (const dataset of datasets) {
    const file = target(dataset.source!);
    const text = file && (await packageText(to, file, 'MCF_DATASET_INVALID'));
    if (text === undefined || text === '' || !file) {
      if (text === '') report(to, 'MCF_DATASET_INVALID', `${file} is empty.`);
      continue;
    }
    if (new TextEncoder().encode(text).length > LIMITS.csv_bytes) {
      report(to, LIMIT, `${file} is larger than ${LIMITS.csv_bytes} bytes.`);
      continue;
    }
    try {
      rows[dataset.id] = parseCsv(text, dataset.columns);
      total += rows[dataset.id]!.length;
    } catch (error) {
      if (!(error instanceof DatasetError)) throw error;
      report(to, 'MCF_DATASET_INVALID', `${file}: ${error.message}`);
    }
  }
  if (total > LIMITS.dataset_rows)
    report(to, LIMIT, `The datasets have more than ${LIMITS.dataset_rows} rows.`, ['datasets']);
  return rows;
}

function setValues(
  to: Reporter,
  figure: FigureSource,
  values: Record<string, number | boolean>,
  at: YamlPath,
): void {
  for (const [name, value] of Object.entries(values)) {
    const parameter = figure.parameters?.find((item) => item.id === name);
    if (!parameter)
      report(to, UNRESOLVED, `The figure "${figure.id}" has no parameter "${name}".`, [
        ...at,
        name,
      ]);
    else if (!acceptsValue(parameter, value))
      report(to, 'MCF_STEPS_INVALID', `The parameter "${name}" cannot have this value.`, [
        ...at,
        name,
      ]);
  }
}

// --------------------------------------------------------------------------- questions

type Rows = Array<Array<string | number>>;

/** Too many items of any kind, also when the question has other faults. */
export function questionCounts(to: Reporter, question: Data): void {
  const { type, answer } = question;
  if (type === 'expression')
    count(to, question.variables, LIMITS.expression_variables, 'variables', ['variables']);
  if (type === 'matrix' && Array.isArray(answer)) {
    count(to, answer, LIMITS.matrix_rows, 'rows', ['answer']);
    const wide = answer.find((row) => Array.isArray(row) && row.length > LIMITS.matrix_columns);
    count(to, wide, LIMITS.matrix_columns, 'columns', ['answer']);
  }
  if (type === 'observation')
    count(to, question.columns, LIMITS.observation_columns, 'columns', ['columns']);
  count(to, question.checks, LIMITS.manipulative_checks, 'checks', ['checks']);
  count(to, question.feedback_cases, LIMITS.feedback_cases, 'feedback cases', ['feedback_cases']);
}

/** Stage 3: rules between the fields of a question. `before`: where its issues start. */
export function questionShape(
  to: Reporter,
  question: Question,
  before: number,
  faulty: boolean,
): void {
  const invalid = (message: string, at: YamlPath) => report(to, QUESTION, message, at);
  if (question.type === 'expression') {
    question.variables?.forEach((variable, i) => {
      if (variable.minimum >= variable.maximum)
        invalid('minimum must be below maximum.', ['variables', i]);
    });
  }
  if (question.type === 'matrix') {
    const grid = (rows: Rows, at: YamlPath) => {
      if (rows.some((row) => row.length !== rows[0]!.length))
        invalid('All rows need the same length.', at);
    };
    const answer = question.answer as Rows;
    grid(answer, ['answer']);
    if (question.row_labels && question.row_labels.length !== answer.length)
      invalid('There must be one label per row.', ['row_labels']);
    if (question.column_labels && question.column_labels.length !== answer[0]!.length)
      invalid('There must be one label per column.', ['column_labels']);
    question.feedback_cases?.forEach((item, i) => {
      const rows = item.answer as Rows;
      if (rows.length !== answer.length || rows.some((row) => row.length !== answer[0]!.length))
        invalid('The answer of a feedback case needs the shape of the answer.', [
          'feedback_cases',
          i,
          'answer',
        ]);
    });
  }
  // A stage that found a fault is the last one: drop the references that were checked with it.
  const own = to.ctx.issues.slice(before);
  if (faulty || own.some((issue) => issue.code === QUESTION))
    to.ctx.issues.splice(
      before,
      own.length,
      ...own.filter((issue) => issue.code === QUESTION || issue.severity !== 'error'),
    );
}

const answers = (question: Question): Array<[unknown, YamlPath]> => [
  [question.answer, ['answer']],
  ...(question.feedback_cases ?? []).map((item, i): [unknown, YamlPath] => [
    item.answer,
    ['feedback_cases', i, 'answer'],
  ]),
];

/** Stages 4 to 6. `before`: where the issues of the question start. */
async function questionRules(
  to: Reporter,
  question: Question,
  figure: KnownFigure | undefined,
  before: number,
): Promise<void> {
  const sound = () => to.ctx.issues.length === before;
  await richReferences(to, questionFields(question));
  questionReferences(to, question, figure);
  if (sound()) questionAnswer(to, question, figure);
  if (sound()) questionExpressions(to, question, figure);
  if (sound()) questionEvaluation(to, question, figure);
}

function questionReferences(
  to: Reporter,
  question: Question,
  figure: KnownFigure | undefined,
): void {
  if (question.type === 'expression')
    duplicate(to, 'MCF_ID_DUPLICATE', ids(question.variables), 'Variable', ['variables']);
  if (question.type === 'observation')
    duplicate(to, 'MCF_ID_DUPLICATE', ids(question.columns), 'Column ID', ['columns']);
  if (question.type === 'manipulative' && figure?.source)
    for (const name of Object.keys(question.answer as object))
      if (!figure.source.parameters?.some((parameter) => parameter.id === name))
        report(to, UNRESOLVED, `The figure has no parameter "${name}".`, ['answer', name]);
}

/** Values that the parameters of the figure cannot take, also when it has a later fault. */
function questionAnswer(to: Reporter, question: Question, figure: KnownFigure | undefined): void {
  if (question.type !== 'manipulative' || !figure?.source) return;
  for (const [name, value] of Object.entries(question.answer as Record<string, number | boolean>))
    if (
      !isSettable(
        figure.source.parameters!.find((item) => item.id === name)!,
        value,
      )
    )
      report(to, QUESTION, `"${name}" cannot be set to this value.`, ['answer', name]);
}

function questionExpressions(
  to: Reporter,
  question: Question,
  figure: KnownFigure | undefined,
): void {
  const expression = (at: YamlPath, check: () => unknown) => {
    try {
      check();
    } catch (error) {
      if (!(error instanceof ExpressionError)) throw error;
      report(to, error.code, error.message, at);
    }
  };
  if (question.type === 'expression')
    for (const [answer, at] of answers(question))
      expression(at, () => {
        const scope = scopeFrom();
        for (const variable of question.variables ?? []) scope.variable(variable.id);
        compile(answer as string | number, scope, 'number');
      });
  if (question.type === 'matrix')
    for (const [answer, at] of answers(question))
      (answer as Rows).forEach((row, r) =>
        row.forEach((entry, c) => {
          if (typeof entry === 'string')
            expression([...at, r, c], () => compile(parseExpression(entry), scopeFrom(), 'number'));
        }),
      );
  const program = figure?.program;
  if (!program || !figure.sound) return;
  if (question.type === 'manipulative')
    question.checks!.forEach((check, i) =>
      expression(['checks', i, 'expression'], () =>
        program.expression(check.expression, 'boolean'),
      ),
    );
  if (question.type === 'observation')
    question.columns!.forEach((column, i) => {
      if (column.expression !== undefined)
        expression(['columns', i, 'expression'], () =>
          program.expression(column.expression!, 'number'),
        );
    });
}

/** Stage 6: rules that need evaluation. */
function questionEvaluation(
  to: Reporter,
  question: Question,
  figure: KnownFigure | undefined,
): void {
  const invalid = (message: string, at: YamlPath) => report(to, QUESTION, message, at);
  const before = to.ctx.issues.length;
  const cases = question.feedback_cases ?? [];
  const same = (index: number) =>
    invalid('This feedback case would be a correct answer.', ['feedback_cases', index, 'answer']);
  switch (question.type) {
    case 'numeric':
    case 'short_answer':
      cases.forEach((item, i) => {
        if (evaluateResponse(question, item.answer).status === 'correct') same(i);
      });
      break;
    case 'expression': {
      const samples = answers(question).map(([answer, at]) => {
        const values = sample(question, answer as string | number, false);
        const usable = values.filter(Number.isFinite).length;
        if (usable < (question.variables?.length ? 8 : 1))
          invalid(
            question.variables?.length
              ? `The answer is defined at only ${usable} of the 32 test points of its variables.`
              : 'The answer is undefined.',
            at,
          );
        return values;
      });
      if (to.ctx.issues.length !== before) break;
      const [values, ...others] = samples as [number[], ...number[][]];
      others.forEach((own, i) => {
        const constant = question.equivalence === 'constant';
        if (equivalent(own, values, constant, question.tolerance)) same(i);
      });
      break;
    }
    case 'matrix': {
      const answer = question.answer as Rows;
      const values = (rows: Rows) => rows.map((row) => row.map((item) => entryValue(item, false)));
      const [own, ...others] = answers(question).map(([rows, at]) => {
        const found = values(rows as Rows);
        if (found.flat().some(Number.isNaN)) invalid('An entry of the answer is undefined.', at);
        return found;
      }) as [number[][], ...number[][][]];
      if (to.ctx.issues.length !== before) break;
      if (own.flat().includes(0) && relativeOnly(question.tolerance))
        invalid('An entry of zero cannot use a relative tolerance alone.', ['tolerance']);
      else
        others.forEach((other, i) => {
          if (matchingEntries(other, answer, question.tolerance) === own.flat().length) same(i);
        });
      break;
    }
    case 'manipulative': {
      if (!figure?.sound || !figure.program) break;
      const { program } = figure;
      const answer = question.answer as Record<string, number | boolean>;
      const failed = checksHold(question, program, answer).indexOf(false);
      if (failed >= 0) invalid('The answer does not satisfy this check.', ['checks', failed]);
      if (checksHold(question, program, {}).every(Boolean))
        invalid('The figure satisfies every check before the learner changes it.', ['checks']);
      program.reset();
      break;
    }
  }
}
