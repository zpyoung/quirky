import { z } from 'zod'
import type { BrainstormAnswer } from '../../../../src/shared/agent-session-brainstorm/brainstorm-events'
import type {
  BrainstormQuestion,
  BrainstormStep,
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

const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined)

const Comment = optional(z.string())

/**
 * The owner's unsent answer to one step, as one form edits it. It travels as a partial
 * `BrainstormAnswer` (see `serializeMobileBrainstormDraft`) so a draft saved on the desktop
 * restores here and the other way round.
 */
export type MobileBrainstormDraft = {
  questions?: Record<string, MobileBrainstormQuestionDraft>
  pick?: string
  verdict?: string
  comment?: string
  where?: 'worktree' | 'here'
  process?: 'sdd' | 'executing-plans' | 'from-spec'
}

export type MobileBrainstormDraftKind = BrainstormStep['kind']

const StoredQuestions = z.object({
  kind: z.literal('questions'),
  answers: optional(z.record(z.string(), QuestionDraft)),
  comment: Comment
})

const StoredDrafts = {
  questions: StoredQuestions,
  approaches: z.object({
    kind: z.literal('approaches'),
    pick: optional(z.string()),
    comment: Comment
  }),
  'design-section': z.object({
    kind: z.literal('design-section'),
    verdict: optional(z.enum(['looks-right', 'needs-changes'])),
    comment: Comment
  }),
  'spec-review': z.object({
    kind: z.literal('spec-review'),
    verdict: optional(z.enum(['sign-off', 'changes'])),
    comment: Comment
  }),
  'mock-review': z.object({
    kind: z.literal('mock-review'),
    verdict: optional(z.enum(['looks-right', 'needs-changes', 'skip'])),
    comment: Comment
  }),
  'hand-off': z.object({
    kind: z.literal('hand-off'),
    where: optional(z.enum(['worktree', 'here'])),
    process: optional(z.enum(['sdd', 'executing-plans', 'from-spec']))
  })
} as const

/** What a stored draft restores as, or an empty one when it is missing, unreadable or another step kind's. */
export function readMobileBrainstormDraft(
  raw: unknown,
  kind: MobileBrainstormDraftKind
): MobileBrainstormDraft {
  const schema = kind === 'edit-card' || kind === 'done' ? null : StoredDrafts[kind]
  const parsed = schema?.safeParse(raw)
  if (!parsed?.success) {
    return {}
  }
  const { data } = parsed
  const draft: MobileBrainstormDraft = {}
  if ('answers' in data && data.answers) {
    draft.questions = data.answers
  }
  if ('pick' in data && data.pick !== undefined) {
    draft.pick = data.pick
  }
  if ('verdict' in data && data.verdict !== undefined) {
    draft.verdict = data.verdict
  }
  if ('comment' in data && data.comment !== undefined) {
    draft.comment = data.comment
  }
  if ('where' in data && data.where !== undefined) {
    draft.where = data.where
  }
  if ('process' in data && data.process !== undefined) {
    draft.process = data.process
  }
  return draft
}

function storedQuestionAnswer(each: MobileBrainstormQuestionDraft) {
  return {
    ...(each.selected.length > 0 ? { selected: each.selected } : {}),
    ...(each.other === '' ? {} : { other: each.other }),
    ...(each.text === '' ? {} : { text: each.text }),
    ...(each.skipped ? { skipped: true } : {})
  }
}

/** The draft as the partial `BrainstormAnswer` both clients store, or null for a step with no draft. */
export function serializeMobileBrainstormDraft(
  draft: MobileBrainstormDraft,
  kind: MobileBrainstormDraftKind
): Record<string, unknown> | null {
  const comment = draft.comment === undefined ? {} : { comment: draft.comment }
  switch (kind) {
    case 'questions':
      return {
        kind,
        ...(draft.questions
          ? {
              answers: Object.fromEntries(
                Object.entries(draft.questions).map(([id, each]) => [
                  id,
                  storedQuestionAnswer(each)
                ])
              )
            }
          : {}),
        ...comment
      }
    case 'approaches':
      return { kind, ...(draft.pick === undefined ? {} : { pick: draft.pick }), ...comment }
    case 'design-section':
    case 'spec-review':
    case 'mock-review':
      return {
        kind,
        ...(draft.verdict === undefined ? {} : { verdict: draft.verdict }),
        ...comment
      }
    case 'hand-off':
      return {
        kind,
        ...(draft.where === undefined ? {} : { where: draft.where }),
        ...(draft.process === undefined ? {} : { process: draft.process })
      }
    case 'edit-card':
    case 'done':
      return null
  }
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
