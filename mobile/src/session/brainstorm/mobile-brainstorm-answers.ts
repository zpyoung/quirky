import { z } from 'zod'
import type { BrainstormAnswer } from '../../../../src/shared/agent-session-brainstorm/brainstorm-events'
import type {
  BrainstormQuestion,
  BrainstormStepOf
} from '../../../../src/shared/agent-session-brainstorm/brainstorm-steps'

export type MobileBrainstormQuestionDraft = {
  selected: string[]
  other: string
  text: string
  skipped: boolean
}

const QuestionDraft = z.object({
  selected: z.array(z.string()).catch([]),
  other: z.string().catch(''),
  text: z.string().catch(''),
  skipped: z.boolean().catch(false)
})

/** The owner's unsent answer to one step. Every field is optional because each card keeps its own. */
const Draft = z.object({
  questions: z.record(z.string(), QuestionDraft).optional(),
  pick: z.string().optional(),
  comment: z.string().optional(),
  where: z.enum(['worktree', 'here']).optional(),
  process: z.enum(['sdd', 'executing-plans', 'from-spec']).optional()
})
export type MobileBrainstormDraft = z.infer<typeof Draft>

/** A draft the host stored, or an empty one when it is missing or unreadable. */
export function readMobileBrainstormDraft(raw: unknown): MobileBrainstormDraft {
  const parsed = Draft.safeParse(raw)
  return parsed.success ? parsed.data : {}
}

const EMPTY_QUESTION_DRAFT: MobileBrainstormQuestionDraft = {
  selected: [],
  other: '',
  text: '',
  skipped: false
}

export function questionDraftOf(
  draft: MobileBrainstormDraft,
  questionId: string
): MobileBrainstormQuestionDraft {
  return draft.questions?.[questionId] ?? EMPTY_QUESTION_DRAFT
}

function questionAnswered(question: BrainstormQuestion, draft: MobileBrainstormQuestionDraft) {
  if (draft.skipped) {
    return true
  }
  return question.type === 'text'
    ? draft.text.trim() !== ''
    : draft.selected.length > 0 || draft.other.trim() !== ''
}

export type QuestionsSubmission =
  | { ok: true; answer: Extract<BrainstormAnswer, { kind: 'questions' }> }
  | { ok: false; errors: Record<string, string> }

/** The answer for a questions step, or what each unanswered question still needs. */
export function buildQuestionsAnswer(
  step: BrainstormStepOf<'questions'>,
  draft: MobileBrainstormDraft
): QuestionsSubmission {
  const errors: Record<string, string> = {}
  const answers: Extract<BrainstormAnswer, { kind: 'questions' }>['answers'] = {}
  for (const question of step.questions) {
    const each = questionDraftOf(draft, question.id)
    if (!questionAnswered(question, each)) {
      errors[question.id] = 'Answer this or skip it.'
      continue
    }
    if (each.skipped) {
      answers[question.id] = { skipped: true }
    } else if (question.type === 'text') {
      answers[question.id] = { text: each.text.trim() }
    } else {
      const other = each.other.trim()
      answers[question.id] = {
        selected: each.selected,
        ...(other === '' ? {} : { other })
      }
    }
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }
  const comment = draft.comment?.trim()
  return {
    ok: true,
    answer: { kind: 'questions', answers, ...(comment ? { comment } : {}) }
  }
}

/** Single choice replaces the selection; multi toggles one option in it. */
export function toggledSelection(
  question: BrainstormQuestion,
  selected: readonly string[],
  optionId: string
): string[] {
  if (question.type === 'multi') {
    return selected.includes(optionId)
      ? selected.filter((each) => each !== optionId)
      : [...selected, optionId]
  }
  return selected.includes(optionId) ? [] : [optionId]
}

export type HandOffOptions = {
  where: { id: 'worktree' | 'here'; label: string; description: string; recommended: boolean }[]
  process: {
    id: 'sdd' | 'executing-plans' | 'from-spec'
    label: string
    description: string
    recommended: boolean
  }[]
}

const WHERE_DEFAULTS: HandOffOptions['where'] = [
  {
    id: 'worktree',
    label: 'New worktree',
    description: 'Start an agent in a fresh worktree with the spec.',
    recommended: true
  },
  {
    id: 'here',
    label: 'Continue here',
    description: 'Implement in this chat.',
    recommended: false
  }
]

const PROCESS_DEFAULT: HandOffOptions['process'] = [
  {
    id: 'from-spec',
    label: 'Implement from the spec',
    description: 'Work straight from the signed-off spec.',
    recommended: true
  }
]

function isWhereId(id: string): id is 'worktree' | 'here' {
  return id === 'worktree' || id === 'here'
}

function isProcessId(id: string): id is 'sdd' | 'executing-plans' | 'from-spec' {
  return id === 'sdd' || id === 'executing-plans' || id === 'from-spec'
}

/** The hand-off choices by what they decide. A folder workspace never offers a worktree. */
export function handOffOptions(
  step: BrainstormStepOf<'hand-off'>,
  workspaceKind: 'git' | 'folder' | undefined
): HandOffOptions {
  const where = step.choices.flatMap((choice) =>
    isWhereId(choice.id) ? [{ ...choice, id: choice.id }] : []
  )
  const process = step.choices.flatMap((choice) =>
    isProcessId(choice.id) ? [{ ...choice, id: choice.id }] : []
  )
  const offeredWhere = where.length > 0 ? where : WHERE_DEFAULTS
  return {
    where: offeredWhere.filter((choice) => workspaceKind !== 'folder' || choice.id !== 'worktree'),
    process: process.length > 0 ? process : PROCESS_DEFAULT
  }
}

/** The recommended choice, else the first. */
export function recommendedChoice<T extends { id: string; recommended: boolean }>(
  choices: readonly T[]
): T | undefined {
  return choices.find((choice) => choice.recommended) ?? choices[0]
}
