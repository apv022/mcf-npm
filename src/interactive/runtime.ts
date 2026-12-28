/** Entry point of the interactive runtime. See docs/figures.md. */
export {
  mountFigure,
  renderFallback,
  type FigureHandle,
  type FigureOptions,
  type FigureState,
  type ObservationValue,
  type RichRenderer,
} from './figure.js';
export { mountSteps, type StepsHandle, type StepsOptions } from './steps.js';
export {
  INPUT_TYPES,
  mountQuestionInput,
  type InputState,
  type InputType,
  type QuestionInputHandle,
  type QuestionInputOptions,
  type QuestionResponse,
} from './inputs.js';
export { evaluateExpression, ExpressionError, parseExpression } from './expression.js';
export { FigureProgram, featuresOf, parseCsv } from './model.js';
export { LABELS, type Labels } from './labels.js';
export type { FigureSource, ParameterValues, QuestionSource, StepsSource } from './types.js';
