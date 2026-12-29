import type { Question } from '../model.js';
import { countText, isBlank, textComplete } from '../scoring.js';
import type { QuestionDefinition } from './types.js';

export interface EssayResult {
  complete: boolean;
  words: number;
  sentences: number;
  keywords: number;
  feedback: string[];
}
/** Counting follows Section 14.7 of the specification; see `countText`. */
export const countWords = (response: string): number => countText(response).words;
export const countSentences = (response: string): number => countText(response).sentences;
export const keywordMatches = (response: string, keywords: string[]): number =>
  countText(response, keywords).keywords;

export function evaluateEssay(response: string, question: QuestionDefinition): EssayResult {
  const { words, sentences, keywords } = countText(response, question.keywords);
  const feedback: string[] = [];
  if (sentences < (question.minimum_sentences ?? 0))
    feedback.push(`Write at least ${question.minimum_sentences} sentences. Current: ${sentences}.`);
  if (words < (question.minimum_words ?? 0))
    feedback.push(`Write at least ${question.minimum_words} words. Current: ${words}.`);
  const required = question.keywords?.length
    ? (question.minimum_keywords ?? question.keywords.length)
    : 0;
  if (keywords < required)
    feedback.push(`Mention at least ${required} required concepts. Current: ${keywords}.`);
  if (!feedback.length && isBlank(response)) feedback.push('Write a response before continuing.');
  return {
    complete: textComplete(question as unknown as Question, response),
    words,
    sentences,
    keywords,
    feedback,
  };
}
