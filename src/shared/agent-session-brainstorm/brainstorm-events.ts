import { z } from 'zod'
import { Decision } from './brainstorm-journal-items'
import { BRAINSTORM_STAGES } from './brainstorm-steps'

const QuestionAnswer = z.object({
  selected: z.array(z.string()).optional(),
  other: z.string().optional(),
  text: z.string().optional(),
  skipped: z.boolean().optional()
})

/** What the owner sent back for a step; `kind` always names the step kind it answers. */
export const BrainstormAnswer = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('questions'),
    answers: z.record(z.string(), QuestionAnswer),
    comment: z.string().optional()
  }),
  z.object({ kind: z.literal('approaches'), pick: z.string(), comment: z.string().optional() }),
  z.object({
    kind: z.literal('mock-review'),
    verdict: z.enum(['looks-right', 'needs-changes', 'skip']),
    comment: z.string().optional(),
    visited: z.array(z.string())
  }),
  z.object({
    kind: z.literal('design-section'),
    verdict: z.enum(['looks-right', 'needs-changes']),
    comment: z.string().optional()
  }),
  z.object({
    kind: z.literal('spec-review'),
    verdict: z.enum(['sign-off', 'changes']),
    comment: z.string().optional()
  }),
  z.object({ kind: z.literal('edit-card') }),
  z.object({
    kind: z.literal('hand-off'),
    where: z.enum(['worktree', 'here']),
    process: z.enum(['sdd', 'executing-plans', 'from-spec'])
  })
])
export type BrainstormAnswer = z.infer<typeof BrainstormAnswer>

/** Everything the owner can do to a brainstorm. The host turns each into one record plus at most
 *  one event turn: a `draft` never produces a turn. */
export const BrainstormOwnerAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('submit'), stepId: z.string(), answer: BrainstormAnswer }),
  z.object({ kind: z.literal('draft'), stepId: z.string(), draft: z.unknown() }),
  z.object({
    kind: z.literal('comment'),
    blockId: z.string(),
    text: z.string(),
    threadId: z.string().optional()
  }),
  z.object({
    kind: z.literal('change'),
    decisionId: z.string(),
    to: z.string().optional(),
    note: z.string().optional()
  }),
  z.object({
    kind: z.literal('confirm-edit'),
    stepId: z.string(),
    decision: z.enum(['confirm', 'cancel'])
  }),
  z.object({ kind: z.literal('continue') }),
  z.object({ kind: z.literal('remind') }),
  z.object({ kind: z.literal('resume'), agent: z.string().optional() })
])
export type BrainstormOwnerAction = z.infer<typeof BrainstormOwnerAction>

/** The most the owner's standing brainstorm instructions may hold. */
export const BRAINSTORM_INSTRUCTIONS_MAX_LENGTH = 8000

/** The directive that opens every brainstorm, so the agent loads the process skill. */
export const BRAINSTORM_START_DIRECTIVE = 'Follow the quirky-brainstorm skill'

const ResumeSnapshot = z.object({
  stage: z.enum(BRAINSTORM_STAGES),
  decisions: z.array(Decision),
  openStepId: z.string().optional(),
  specPath: z.string().optional()
})

const BRAINSTORM_ID_SOURCE = '[0-9a-f-]{36}'

const eventFields = {
  brainstormId: z.string().regex(new RegExp(`^${BRAINSTORM_ID_SOURCE}$`)),
  stepId: z.string().optional()
}

/** One owner action as the agent receives it, carried in a single user turn. */
export const BrainstormEvent = z.discriminatedUnion('kind', [
  z.object({
    ...eventFields,
    kind: z.literal('brainstorm-start'),
    payload: z.object({ idea: z.string(), instructions: z.string(), directive: z.string() })
  }),
  z.object({
    ...eventFields,
    kind: z.literal('submit'),
    stepId: z.string(),
    payload: z.object({ answer: BrainstormAnswer })
  }),
  z.object({
    ...eventFields,
    kind: z.literal('comment'),
    payload: z.object({
      blockId: z.string(),
      threadId: z.string(),
      text: z.string()
    })
  }),
  z.object({
    ...eventFields,
    kind: z.literal('edit-request'),
    payload: z.object({
      decisionId: z.string(),
      to: z.string().optional(),
      note: z.string().optional()
    })
  }),
  z.object({
    ...eventFields,
    kind: z.literal('edit-decision'),
    stepId: z.string(),
    payload: z.object({ decision: z.enum(['confirm', 'cancel']) })
  }),
  z.object({ ...eventFields, kind: z.literal('continue'), payload: z.object({}) }),
  z.object({ ...eventFields, kind: z.literal('brainstorm-reminder'), payload: z.object({}) }),
  z.object({
    ...eventFields,
    kind: z.literal('brainstorm-resume'),
    payload: z.object({
      snapshot: ResumeSnapshot,
      instructions: z.string().max(BRAINSTORM_INSTRUCTIONS_MAX_LENGTH).optional()
    })
  }),
  z.object({
    ...eventFields,
    kind: z.literal('brainstorm-handoff'),
    payload: z.object({
      where: z.enum(['worktree', 'here']),
      process: z.enum(['sdd', 'executing-plans', 'from-spec']),
      specPath: z.string()
    })
  })
])
export type BrainstormEvent = z.infer<typeof BrainstormEvent>

const ENVELOPE = new RegExp(
  `^<brainstorm-event kind="([a-z-]+)" brainstorm="(${BRAINSTORM_ID_SOURCE})">\\n([\\s\\S]*)\\n</brainstorm-event>$`
)

const InnerEvent = z.object({
  kind: z.string(),
  stepId: z.string().optional(),
  payload: z.unknown()
})

/** The user turn that delivers `event` to the agent. `<` is escaped inside the JSON so owner text
 *  can never spell a closing tag. */
export function formatBrainstormEventTurn(event: BrainstormEvent): string {
  const inner = JSON.stringify({
    kind: event.kind,
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    payload: event.payload
  }).replace(/</g, '\\u003c')
  return `<brainstorm-event kind="${event.kind}" brainstorm="${event.brainstormId}">\n${inner}\n</brainstorm-event>`
}

/** The event a user turn carries, or null when the text is anything but exactly one envelope. A
 *  chat message the owner types never matches, so it is shown as typed. */
export function parseBrainstormEventTurn(text: string): BrainstormEvent | null {
  const match = ENVELOPE.exec(text)
  if (!match) {
    return null
  }
  const [, kind, brainstormId, body] = match
  let json: unknown
  try {
    json = JSON.parse(body ?? '')
  } catch {
    return null
  }
  const inner = InnerEvent.safeParse(json)
  if (!inner.success || inner.data.kind !== kind) {
    return null
  }
  const parsed = BrainstormEvent.safeParse({ ...inner.data, brainstormId })
  return parsed.success ? parsed.data : null
}
