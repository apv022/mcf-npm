export interface QuestionDefinition {
  id: string;
  type: string;
  answer?: unknown;
  answers?: string[];
  tolerance?: number | { absolute?: number; relative?: number };
  unit?: string;
  normalization?: {
    trim?: boolean;
    case_sensitive?: boolean;
    collapse_whitespace?: boolean;
    unicode?: 'NFC' | 'NFD' | 'NFKC' | 'NFKD' | 'none';
  };
  scoring?: 'exact' | 'partial';
  evaluation?: 'automatic' | 'manual' | 'completion' | 'ungraded';
  options?: Array<{ id: string; weight?: number }>;
  premises?: Array<{ id: string }>;
  responses?: Array<{ id: string }>;
  items?: Array<{ id: string }>;
  reuse_responses?: boolean;
  points: number;
  required: boolean;
  minimum_words?: number;
  minimum_sentences?: number;
  keywords?: string[];
  minimum_keywords?: number;
  minimum_rows?: number;
  figure?: string;
  feedback_cases?: Array<{ feedback: string }>;
  checks?: Array<{ feedback?: string }>;
  columns?: Array<{ id: string; expression?: string | number }>;
  starter?: string;
}
export interface ActivityDefinition {
  id: string;
  type: 'notes' | 'practice' | 'assessment' | 'assignment';
  evaluation?: 'automatic' | 'manual' | 'completion' | 'ungraded';
  passing_score?: number;
  randomize?: boolean;
  question_pool_size?: number;
  submission?: {
    modes: Array<'text' | 'file' | 'url'>;
    minimum_files?: number;
    maximum_files?: number;
    accepted_media_types?: string[];
    maximum_file_size?: number;
  };
  questions: QuestionDefinition[];
}
export interface CourseDefinition {
  mcf: '1.0' | '1.1' | '1.2-rc.1';
  id: string;
  version?: string;
  kind: 'course' | 'module' | 'lesson';
  title: string;
  lessons: Array<{
    id: string;
    title: string;
    activities?: ActivityDefinition[];
    completion?: CompletionExpression;
  }>;
}
export interface QuestionState {
  response: unknown;
  complete: boolean;
  correct: boolean | null;
  attempted: boolean;
  checked: boolean;
  earned: number | null;
}
export interface AssessmentState {
  submitted: boolean;
  score: number;
  possible: number;
  passed: boolean | null;
  pendingManual: boolean;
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
export interface ProgressState {
  schema: 2;
  courseId: string;
  version: string | null;
  questions: Record<string, QuestionState>;
  activities: Record<string, boolean>;
  assessments: Record<string, AssessmentState>;
  lessons: Record<string, boolean>;
  questionOrders: Record<string, string[]>;
  matchingOrders: Record<string, string[]>;
  orderingOrders: Record<string, string[]>;
  manualCompletions: Record<string, boolean>;
  completedAt: string | null;
}
