import type { Label } from '../domain'

/** How each label is named in the editor and the overview, and what removing it means. */
export const LABEL_TEXT: Record<Label, { name: string; plural: string; hint: string; done: string }> = {
  question: { name: 'Question', plural: 'Questions', hint: '(or end the text with ?)', done: 'Answered' },
  todo: { name: 'TODO', plural: 'TODOs', hint: '(or start the text with TODO:)', done: 'Done' },
}
