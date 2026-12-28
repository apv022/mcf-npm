/** Decoded `mcf-figure` and `mcf-steps` blocks and the question fields that inputs need. */
export type NumericSource = string | number;
export type BooleanSource = string | boolean;
export type PointSource = readonly NumericSource[];

export interface ParameterSource {
  id: string;
  label: string;
  type?: 'number' | 'boolean' | 'choice';
  value: number | boolean;
  unit?: string;
  minimum?: number;
  maximum?: number;
  step?: number;
  choices?: readonly { value: number; label: string }[];
}
export interface DefinitionFields {
  id: string;
  expression: string | number | boolean;
  arguments?: readonly string[];
  label?: string;
  unit?: string;
}
export interface DatasetSource {
  id: string;
  columns: readonly string[];
  rows?: readonly (readonly (number | null)[])[];
  source?: string;
}
export interface StateSource {
  id: string;
  initial: NumericSource;
  rate?: NumericSource;
  next?: NumericSource;
  label?: string;
  unit?: string;
}
export interface TimeSource {
  end: number;
  step: number;
  unit?: string;
  label?: string;
  cursor?: number;
}
export interface ModelSource {
  time: TimeSource;
  state: readonly StateSource[];
  stop?: BooleanSource;
}
export type ObservationSource =
  string | { expression: NumericSource; label: string; unit?: string };
export interface RepeatSource {
  index: string;
  from: NumericSource;
  to: NumericSource;
}
export type LineStyle = 'solid' | 'dashed' | 'dotted';
export type Emphasis = 'normal' | 'strong' | 'muted';
export interface MarkSource {
  type: string;
  id?: string;
  label?: string;
  value?: NumericSource;
  unit?: string;
  detail?: string;
  when?: BooleanSource;
  repeat?: RepeatSource;
  series?: number;
  line?: LineStyle;
  emphasis?: Emphasis;
  fill?: boolean;
  variable?: string;
  dataset?: string;
  as?: 'points' | 'line' | 'bars';
  levels?: readonly number[];
  columns?: number;
  rows?: number;
  length?: 'proportional' | 'uniform';
  drag?: readonly ('x' | 'y')[];
  text?: string;
  align?: 'start' | 'middle' | 'end';
  source?: string;
  [field: string]: unknown;
}
export interface AxisSource {
  minimum: number;
  maximum: number;
  label?: string;
  unit?: string;
  scale?: 'linear' | 'log';
  grid?: boolean;
  ticks?: number | readonly { value: number; label: string }[];
}
interface ViewCommon {
  id?: string;
  title?: string;
  description?: string;
}
export interface PlotSource extends ViewCommon {
  type: 'plot';
  x: AxisSource;
  y: AxisSource;
  aspect?: 'fill' | 'equal';
  marks: readonly MarkSource[];
}
export interface DiagramSource extends ViewCommon {
  type: 'diagram';
  extent: { x: readonly [number, number]; y: readonly [number, number] };
  marks: readonly MarkSource[];
}
export interface SpaceSource extends ViewCommon {
  type: 'space';
  x: AxisSource;
  y: AxisSource;
  z: AxisSource;
  camera?: { azimuth?: number; elevation?: number };
  marks: readonly MarkSource[];
}
export interface FlowNode {
  id: string;
  text: string;
  shape?: 'process' | 'decision' | 'terminal' | 'data';
  series?: number;
  emphasis?: Emphasis;
  detail?: string;
}
export interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  line?: LineStyle;
}
export interface FlowSource extends ViewCommon {
  type: 'flow';
  direction?: 'down' | 'right';
  nodes: readonly FlowNode[];
  edges: readonly FlowEdge[];
}
export interface TimelineEvent {
  id: string;
  date: string;
  title: string;
  at?: number;
  range?: { from: number; to: number };
  detail?: string;
  series?: number;
}
export interface TimelineSource extends ViewCommon {
  type: 'timeline';
  events: readonly TimelineEvent[];
  unit?: string;
}
export interface ComponentSource {
  type: string;
  id?: string;
  from?: readonly [number, number];
  to?: readonly [number, number];
  at?: readonly [number, number];
  closed?: BooleanSource;
  label?: string;
  value?: NumericSource;
  unit?: string;
  detail?: string;
  series?: number;
  emphasis?: Emphasis;
}
export interface CircuitSource extends ViewCommon {
  type: 'circuit';
  components: readonly ComponentSource[];
}
export interface TableSource extends ViewCommon {
  type: 'table';
  columns: readonly { label: string; expression: NumericSource; unit?: string }[];
  repeat: RepeatSource;
}
export type ViewSource =
  | PlotSource
  | DiagramSource
  | SpaceSource
  | FlowSource
  | TimelineSource
  | CircuitSource
  | TableSource;
export interface FallbackSource {
  image?: string;
  text?: string;
  table?: { columns: readonly string[]; rows: readonly (readonly (string | number)[])[] };
}
export interface FigureSource {
  id: string;
  description: string;
  title?: string;
  caption?: string;
  parameters?: readonly ParameterSource[];
  definitions?: readonly DefinitionFields[];
  datasets?: readonly DatasetSource[];
  model?: ModelSource;
  views: readonly ViewSource[];
  observations?: readonly ObservationSource[];
  fallback?: FallbackSource;
  extensions?: Record<string, unknown>;
}
export type ParameterValues = Record<string, number | boolean>;

export interface QuestionSource {
  id: string;
  type: string;
  prompt: string;
  [field: string]: unknown;
}
export interface StepSource {
  id: string;
  content: string;
  title?: string;
  hint?: string;
  check?: QuestionSource;
  figure?: { id: string; set: ParameterValues };
}
export interface StepsSource {
  id: string;
  title: string;
  introduction?: string;
  steps: readonly StepSource[];
  conclusion?: string;
  extensions?: Record<string, unknown>;
}
