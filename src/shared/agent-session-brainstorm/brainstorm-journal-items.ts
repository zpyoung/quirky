// The two journal item kinds a brainstorm writes. Each keeps one item per identity and revises it
// in place: a step per `stepId` (open, then answered or superseded), the state per brainstorm.
// A client without `AGENT_SESSION_BRAINSTORM_CAPABILITY` is sent a status row instead of either.

import { z } from 'zod'
import type { AgentJournalItemIdentity } from '../agent-session-journal-types'
import type { BrainstormAnswer } from './brainstorm-events'
import { BRAINSTORM_STAGES, type BrainstormStep, type Stage } from './brainstorm-steps'

export const BRAINSTORM_ITEM_KINDS = ['brainstorm-step', 'brainstorm-state'] as const
export type BrainstormItemKind = (typeof BRAINSTORM_ITEM_KINDS)[number]

export function isBrainstormItemKind(kind: string): kind is BrainstormItemKind {
  return BRAINSTORM_ITEM_KINDS.some((each) => each === kind)
}

/** One thing the brainstorm settled, or assumed, or still has open. */
export const Decision = z.object({
  id: z.string(),
  stage: z.enum(BRAINSTORM_STAGES),
  area: z.string(),
  label: z.string(),
  value: z.string(),
  status: z.enum(['confirmed', 'assumed', 'open']),
  note: z.string().optional()
})
export type Decision = z.infer<typeof Decision>

/** A comment conversation anchored to one block (see `blockId` helpers below). */
export const Thread = z.object({
  id: z.string(),
  blockId: z.string(),
  stepId: z.string().optional(),
  messages: z.array(
    z.object({ from: z.enum(['owner', 'agent']), text: z.string(), at: z.string() })
  ),
  resolution: z.enum(['addressed', 'not-addressed']).optional()
})
export type Thread = z.infer<typeof Thread>

/** A step the agent posted. `open` until the owner answers it, `superseded` once a later step
 *  replaces it unanswered. */
export type AgentJournalBrainstormStepItem = {
  kind: 'brainstorm-step'
  brainstormId: string
  stepId: string
  step: BrainstormStep
  state: 'open' | 'answered' | 'superseded'
  answer?: BrainstormAnswer
  answeredAt?: string
}

/** Everything the panel, header chip and rail show; only the newest revision matters. */
export type AgentJournalBrainstormStateItem = {
  kind: 'brainstorm-state'
  brainstormId: string
  title: string
  slug: string
  workspaceKind: 'git' | 'folder'
  agentHasQuirk: boolean
  stage: Stage
  stages: Stage[]
  readOnly: boolean
  decisions: Decision[]
  threads: Thread[]
  status?: {
    text: string
    stage?: Stage
    progress?: string
    interruptible: boolean
    startedAt: string
  }
  research?: 'ran' | 'skipped'
  paused?: { reason: 'usage-limit' | 'exited' | 'start-failed'; resetsAt?: string }
  stalled?: boolean
  mocks: { version: number; screens: number; states: number; gaps: number }[]
  specPath?: string
  handedOff?: { where: 'worktree' | 'here'; worktreeId?: string; sessionId?: string }
  done: boolean
}

export type AgentJournalBrainstormItem =
  | AgentJournalBrainstormStepItem
  | AgentJournalBrainstormStateItem

const Stages = z.enum(BRAINSTORM_STAGES)

// `step` and `answer` are checked only for their `kind`: a newer build adding a step kind or key
// must not make its chat damage here. Readers run `validateBrainstormStep` before drawing a card.
const OpenObject = z.looseObject({ kind: z.string().min(1) })

export const BRAINSTORM_ITEM_ARMS = [
  z.object({
    kind: z.literal('brainstorm-step'),
    brainstormId: z.string().min(1),
    stepId: z.string().min(1),
    step: OpenObject,
    state: z.enum(['open', 'answered', 'superseded']),
    answer: OpenObject.optional(),
    answeredAt: z.string().optional()
  }),
  z.object({
    kind: z.literal('brainstorm-state'),
    brainstormId: z.string().min(1),
    title: z.string(),
    slug: z.string(),
    workspaceKind: z.enum(['git', 'folder']),
    agentHasQuirk: z.boolean(),
    stage: Stages,
    stages: z.array(Stages),
    readOnly: z.boolean(),
    decisions: z.array(Decision),
    threads: z.array(Thread),
    status: z
      .object({
        text: z.string(),
        stage: Stages.optional(),
        progress: z.string().optional(),
        interruptible: z.boolean(),
        startedAt: z.string()
      })
      .optional(),
    research: z.enum(['ran', 'skipped']).optional(),
    paused: z
      .object({
        reason: z.enum(['usage-limit', 'exited', 'start-failed']),
        resetsAt: z.string().optional()
      })
      .optional(),
    stalled: z.boolean().optional(),
    mocks: z.array(
      z.object({
        version: z.number().int().positive(),
        screens: z.number().int().nonnegative(),
        states: z.number().int().nonnegative(),
        gaps: z.number().int().nonnegative()
      })
    ),
    specPath: z.string().optional(),
    handedOff: z
      .object({
        where: z.enum(['worktree', 'here']),
        worktreeId: z.string().optional(),
        sessionId: z.string().optional()
      })
      .optional(),
    done: z.boolean()
  })
] as const

export function brainstormStepIdentity(
  brainstormId: string,
  stepId: string
): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `brainstorm-step:${brainstormId}:${stepId}` }
}

export function brainstormStateIdentity(brainstormId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `brainstorm-state:${brainstormId}` }
}

/** Where on a mock the owner pinned a comment; percentages are of the frame, whole numbers. */
export type MockPin = {
  version: number
  screen: string
  state: string
  pin: string
  xPct: number
  yPct: number
}

export type ParsedBlockId =
  | { kind: 'step'; stepId: string; blockKey: string }
  | { kind: 'spec'; sectionId: string }
  | ({ kind: 'mock' } & MockPin)

export function stepBlockId(stepId: string, blockKey: string): string {
  return `step:${stepId}:${blockKey}`
}

export function specBlockId(sectionId: string): string {
  return `spec:${sectionId}`
}

export function mockPinBlockId(pin: MockPin): string {
  return `mock:v${pin.version}/${pin.screen}/${pin.state}/${pin.pin}/x${pin.xPct}-y${pin.yPct}`
}

const STEP_BLOCK = /^step:([^:]+):(.+)$/
const SPEC_BLOCK = /^spec:(.+)$/
const MOCK_BLOCK = /^mock:v(\d+)\/([^/]+)\/([^/]+)\/([^/]+)\/x(\d+)-y(\d+)$/

/** The parts of a comment anchor, or null for text that is not one this module wrote. */
export function parseBrainstormBlockId(blockId: string): ParsedBlockId | null {
  const step = STEP_BLOCK.exec(blockId)
  if (step?.[1] && step[2]) {
    return { kind: 'step', stepId: step[1], blockKey: step[2] }
  }
  const spec = SPEC_BLOCK.exec(blockId)
  if (spec?.[1]) {
    return { kind: 'spec', sectionId: spec[1] }
  }
  const mock = MOCK_BLOCK.exec(blockId)
  if (mock?.[1] && mock[2] && mock[3] && mock[4] && mock[5] && mock[6]) {
    return {
      kind: 'mock',
      version: Number(mock[1]),
      screen: mock[2],
      state: mock[3],
      pin: mock[4],
      xPct: Number(mock[5]),
      yPct: Number(mock[6])
    }
  }
  return null
}
