export type McfVersion = '1.0' | '1.1' | '1.2-rc.1';
export type PackageKind = 'course' | 'module' | 'lesson' | 'question_bank' | 'asset_collection';
export type Severity = 'error' | 'warning' | 'info';
export type Evaluation = 'automatic' | 'manual' | 'completion' | 'ungraded';
export type QuestionType =
  | 'multiple_choice'
  | 'multiple_select'
  | 'true_false'
  | 'numeric'
  | 'short_answer'
  | 'essay'
  | 'open_response'
  | 'matching'
  | 'ordering'
  | 'expression'
  | 'matrix'
  | 'manipulative'
  | 'observation'
  | 'code';
export type ActivityType = 'notes' | 'practice' | 'assessment' | 'assignment';
export type ExtensionMap = Record<string, { required: boolean; data: unknown }>;

export interface SourceLocation {
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
}
export interface Diagnostic {
  code: string;
  severity: Severity;
  message: string;
  file: string;
  location?: SourceLocation;
  object_id?: string;
}
/** @deprecated Use Diagnostic. */
export type ValidationIssue = Diagnostic;

export interface Option {
  id: string;
  text: string;
  feedback?: string;
  weight?: number;
}
export interface TextItem {
  id: string;
  text: string;
  feedback?: string;
}
export type Tolerance = number | { absolute?: number; relative?: number };
export type ParameterValues = Record<string, number | boolean>;
/** Feedback for a typical error; `answer` has the form of the question's own answer. */
export interface FeedbackCase {
  answer: unknown;
  feedback: string;
  tolerance?: Tolerance;
}
export interface ExpressionVariable {
  id: string;
  minimum: number;
  maximum: number;
  integer?: boolean;
}
export interface ManipulativeCheck {
  expression: string | boolean;
  feedback?: string;
  weight?: number;
}
export interface ObservationColumn {
  id: string;
  label: string;
  type?: 'number' | 'text';
  unit?: string;
  expression?: string | number;
}
export interface CodeTest {
  input?: string;
  expected: string;
  description?: string;
}
export interface QuestionReference {
  bank: string;
  question: string;
  extensions?: ExtensionMap;
}
export interface Question {
  id: string;
  type: QuestionType;
  prompt: string;
  options?: Option[];
  premises?: TextItem[];
  responses?: TextItem[];
  items?: TextItem[];
  answer?: unknown;
  answers?: string[];
  tolerance?: Tolerance;
  unit?: string;
  normalization?: {
    trim?: boolean;
    case_sensitive?: boolean;
    collapse_whitespace?: boolean;
    unicode?: 'NFC' | 'NFD' | 'NFKC' | 'NFKD' | 'none';
  };
  scoring?: 'exact' | 'partial';
  reuse_responses?: boolean;
  hint?: string;
  explanation?: string;
  points: number;
  required: boolean;
  evaluation?: Evaluation;
  learning_outcomes?: string[];
  rubric?: string;
  minimum_words?: number;
  minimum_sentences?: number;
  keywords?: string[];
  minimum_keywords?: number;
  /** MCF 1.2: a figure of the lesson that is shown with the question. */
  figure?: string;
  feedback_cases?: FeedbackCase[];
  /** `expression` */
  variables?: ExpressionVariable[];
  equivalence?: 'exact' | 'constant';
  /** `matrix` */
  row_labels?: string[];
  column_labels?: string[];
  /** `manipulative` */
  checks?: ManipulativeCheck[];
  /** `observation` */
  columns?: ObservationColumn[];
  minimum_rows?: number;
  /** `code` */
  language?: string;
  starter?: string;
  solution?: string;
  tests?: CodeTest[];
  extensions?: ExtensionMap;
  source_reference?: QuestionReference;
}
/** A `mcf-figure` mapping as authored. `mcf-npm/interactive` interprets it. */
export interface Figure {
  id: string;
  title?: string;
  description: string;
  caption?: string;
  parameters?: Array<{ id: string; label: string; [field: string]: unknown }>;
  definitions?: Array<{ id: string; [field: string]: unknown }>;
  datasets?: Array<{
    id: string;
    columns: string[];
    rows?: Array<Array<number | null>>;
    source?: string;
  }>;
  model?: { [field: string]: unknown };
  views: Array<{
    type: string;
    marks?: Array<{ type: string; source?: string }>;
    [field: string]: unknown;
  }>;
  observations?: unknown[];
  fallback?: FigureFallback;
  extensions?: ExtensionMap;
}
export interface FigureFallback {
  image?: string;
  text?: string;
  table?: { columns: string[]; rows: Array<Array<number | string>> };
}
/** A `mcf-steps` mapping as authored. */
export interface Steps {
  id: string;
  title: string;
  introduction?: string;
  steps: Step[];
  conclusion?: string;
  extensions?: ExtensionMap;
}
export interface Step {
  id: string;
  title?: string;
  content: string;
  hint?: string;
  /** A question as authored, without defaults; it never has `points` or `required`. */
  check?: Partial<Question> & Pick<Question, 'id' | 'type' | 'prompt'>;
  figure?: { id: string; set: ParameterValues };
}
/** The body of an activity in order (MCF 1.2, Appendix A). */
export type Block =
  | { kind: 'markdown'; content: string }
  | { kind: 'question'; id: string }
  | { kind: 'question_ref'; bank: string; question: string }
  | { kind: 'figure'; figure: Figure }
  | { kind: 'steps'; steps: Steps };
export interface Submission {
  modes: Array<'text' | 'file' | 'url'>;
  minimum_files?: number;
  maximum_files?: number;
  accepted_media_types?: string[];
  maximum_file_size?: number;
}
export interface Activity {
  id: string;
  type: ActivityType;
  title?: string;
  passing_score?: number;
  randomize?: boolean;
  question_pool_size?: number;
  evaluation?: Evaluation;
  submission?: Submission;
  rubric?: string;
  content: string;
  questions: Question[];
  question_references?: QuestionReference[];
  /** MCF 1.2 only. */
  blocks?: Block[];
  extensions?: ExtensionMap;
  [metadata: string]: unknown;
}
export interface CompletionExpression {
  all?: Array<CompletionExpression | CompletionCondition>;
  any?: Array<CompletionExpression | CompletionCondition>;
}
export interface CompletionCondition {
  activity?: string;
  question?: string;
  requirement:
    'viewed' | 'attempted' | 'answered' | 'submitted' | 'passed' | 'manually_marked_complete';
  minimum_score?: number;
}
export interface Lesson {
  id: string;
  title: string;
  description?: string;
  authors?: string[];
  license?: string;
  source: string;
  activities: Activity[];
  rubrics?: Rubric[];
  completion?: CompletionExpression;
  extensions?: ExtensionMap;
  [metadata: string]: unknown;
}
export interface Chapter {
  id: string;
  title: string;
  description?: string;
  source: string;
  lessons: Lesson[];
  extensions?: ExtensionMap;
  [metadata: string]: unknown;
}
export interface RubricLevel {
  id: string;
  description: string;
  points: number;
}
export interface RubricCriterion {
  id: string;
  description: string;
  levels: RubricLevel[];
}
export interface Rubric {
  id: string;
  title: string;
  criteria: RubricCriterion[];
  description?: string;
  extensions?: ExtensionMap;
}
export interface Relationship {
  type: string;
  package: string;
  version?: string;
  language?: string;
  href?: string;
}
export interface Asset {
  id: string;
  source: string;
  [field: string]: unknown;
}
export interface PackageBase {
  mcf: McfVersion;
  kind: PackageKind;
  id: string;
  title: string;
  language: string;
  description?: string;
  authors?: string[];
  license?: string;
  version?: string;
  cover?: string;
  root: string;
  relationships?: Relationship[];
  assets?: Asset[];
  rubrics?: Rubric[];
  extensions?: ExtensionMap;
  diagnostics: Diagnostic[];
  sourceType: 'directory' | 'archive';
  [metadata: string]: unknown;
}
export interface Course extends PackageBase {
  kind: 'course';
  /** Original learner-renderable package kind when adapted for compilation. */
  sourceKind?: 'course' | 'module' | 'lesson';
  chapters: Chapter[];
}
export interface ModulePackage extends PackageBase {
  kind: 'module';
  lessons: Lesson[];
}
export interface LessonPackage extends PackageBase {
  kind: 'lesson';
  entry: string;
  lesson: Lesson;
}
export interface QuestionBankPackage extends PackageBase {
  kind: 'question_bank';
  entry: string;
  /** The header of the bank file. */
  bank?: { id: string; title: string; description?: string; extensions?: ExtensionMap };
  questions: Question[];
}
export interface AssetCollectionPackage extends PackageBase {
  kind: 'asset_collection';
}
export type McfPackage =
  Course | ModulePackage | LessonPackage | QuestionBankPackage | AssetCollectionPackage;

export class ValidationError extends Error {
  readonly name = 'ValidationError';
  constructor(public issues: Diagnostic[]) {
    super(
      issues
        .map(
          (item) =>
            `${item.file}${item.location?.line ? `:${item.location.line}${item.location.column ? `:${item.location.column}` : ''}` : ''}: ${item.code}: ${item.message}`,
        )
        .join('\n'),
    );
  }
}
