import { z } from 'zod'

/**
 * Durable bot assignments: one unit of delegated work on a bot item, with its parent, workstream,
 * owner, acceptance criteria, permitted actions, deadline, budget reference and results. The
 * assignment ID is stable, so a replay, a restart or a second delivery lands on the same record.
 */

export const BOT_ASSIGNMENT_STATES = ['open', 'done', 'canceled'] as const
export type BotAssignmentState = (typeof BOT_ASSIGNMENT_STATES)[number]

export const BOT_ASSIGNMENT_KINDS = [
  'task',
  'triage',
  'research',
  'implement',
  'review',
  'monitor'
] as const
export type BotAssignmentKind = (typeof BOT_ASSIGNMENT_KINDS)[number]

/**
 * Who carries the work out. `bot` wakes a standing bot on a new item; `worker` has the assigning
 * bot launch a development agent through Quirky's own `agent.launch`; `native` is bounded research
 * inside the assigning Mercury session through its own delegation, with nothing launched.
 */
export const BOT_ASSIGNMENT_EXECUTORS = ['bot', 'worker', 'native'] as const
export type BotAssignmentExecutorKind = (typeof BOT_ASSIGNMENT_EXECUTORS)[number]

export type BotAssignmentExecutor =
  | { kind: 'bot'; botId: string }
  | { kind: 'worker'; agent: string }
  | { kind: 'native' }

/** What an assignment's carrier may do. A child never gets one its parent lacks. */
export const BOT_ASSIGNMENT_ACTIONS = [
  'read',
  'reproduce',
  'research',
  'worktree',
  'launch-worker',
  'commit',
  'push',
  'open-pr',
  'review',
  'monitor',
  'message-session',
  'delegate'
] as const
export type BotAssignmentAction = (typeof BOT_ASSIGNMENT_ACTIONS)[number]

/** Never granted to an assignment: these stay behind the owner's own policy and rules. */
export const BOT_ASSIGNMENT_OWNER_ONLY_ACTIONS = ['merge', 'release', 'deploy'] as const

/** Native research may only read; it cannot launch, write or delegate further. */
export const BOT_ASSIGNMENT_NATIVE_ACTIONS: readonly BotAssignmentAction[] = ['read', 'research']

/** Mercury's own delegation runs at most 6 tasks a call and no grandchildren; assignments match it. */
export const BOT_ASSIGNMENT_MAX_DEPTH = 3
export const BOT_ASSIGNMENT_MAX_CHILDREN = 6
export const BOT_ASSIGNMENT_TITLE_MAX = 200
export const BOT_ASSIGNMENT_ACCEPTANCE_MAX = 12
export const BOT_ASSIGNMENT_SUMMARY_MAX = 4000

export const BOT_ASSIGNMENT_EVIDENCE_KINDS = [
  'reproduction',
  'review',
  'checks',
  'monitor'
] as const
export type BotAssignmentEvidenceKind = (typeof BOT_ASSIGNMENT_EVIDENCE_KINDS)[number]

export const BOT_ASSIGNMENT_VERDICTS = ['pass', 'fail'] as const
export type BotAssignmentVerdict = (typeof BOT_ASSIGNMENT_VERDICTS)[number]

/** Why the store turned a request away, so callers and tests can tell refusals apart. */
export const BOT_ASSIGNMENT_REFUSALS = [
  'conflict',
  'not-found',
  'closed',
  'canceled',
  'cycle',
  'depth',
  'fanout',
  'broader-grant',
  'owner-policy',
  'self-review',
  'stale-attempt',
  'stale-revision',
  'stale-commit',
  'not-ready',
  'competing-result',
  'not-yours'
] as const
export type BotAssignmentRefusalCode = (typeof BOT_ASSIGNMENT_REFUSALS)[number]

/** A link to proof, never the proof's contents: a PR, a check run, a commit, a worker session. */
export const botAssignmentEvidenceRefSchema = z
  .object({
    kind: z.enum(['pr', 'check', 'commit', 'session', 'issue', 'url']),
    ref: z.string().trim().min(1).max(500)
  })
  .strict()
export type BotAssignmentEvidenceRef = z.infer<typeof botAssignmentEvidenceRefSchema>

/** The one accepted outcome an assignment's carrier reported. */
export type BotAssignmentResult = {
  resultId: string
  attempt: number
  summary: string
  commitSha: string | null
  prUrl: string | null
  refs: BotAssignmentEvidenceRef[]
  at: number
}

/** Review, checks or monitoring evidence, bound to the exact commit it judged. */
export type BotAssignmentEvidence = {
  id: string
  assignmentId: string
  kind: BotAssignmentEvidenceKind
  verdict: BotAssignmentVerdict
  commitSha: string | null
  /** The assignment whose carrier produced it; a reviewer is never the implementer. */
  fromAssignmentId: string | null
  refs: BotAssignmentEvidenceRef[]
  state: 'valid' | 'stale'
  at: number
}

/** Why an open assignment can't finish yet, as the workstream and bot settings show it. */
export const BOT_ASSIGNMENT_BLOCKERS = [
  'awaiting-result',
  'awaiting-review',
  'review-failed',
  'awaiting-checks',
  'checks-failed',
  'awaiting-monitor',
  'evidence-stale',
  'children-open',
  'deadline-passed',
  'worker-disconnected',
  'worker-unverifiable',
  'worker-stop-needed',
  'delegation-unconfirmed',
  'wake-waiting'
] as const
export type BotAssignmentBlocker = (typeof BOT_ASSIGNMENT_BLOCKERS)[number]

/** One assignment as the desktop, the phone and the workstream show it. */
export type BotAssignmentView = {
  assignmentId: string
  botId: string
  itemId: string
  title: string
  kind: BotAssignmentKind
  executor: BotAssignmentExecutor
  owner: string
  workstreamId: string | null
  parentAssignmentId: string | null
  rootAssignmentId: string
  depth: number
  acceptance: string[]
  permittedActions: BotAssignmentAction[]
  deadlineAt: number | null
  budgetRef: string | null
  reviewOf: string | null
  state: BotAssignmentState
  revision: number
  attempt: number
  headSha: string | null
  blockers: BotAssignmentBlocker[]
  result: BotAssignmentResult | null
  evidence: BotAssignmentEvidence[]
  /** Turns and rewakes spent on this assignment's item. */
  usage: { turns: number; rewakes: number }
  cancelReason: string | null
  createdAt: number
  updatedAt: number
}
