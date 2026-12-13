import type {
  BotAssignmentAction,
  BotAssignmentExecutor,
  BotAssignmentKind
} from '../../shared/bots/bot-assignment-types'

/**
 * The one way to open a bot assignment, shared by the Avatar's `bot_assign` proposals and the
 * durable assignment store, so there is a single source of truth for every assignment.
 */

export type MercuryAssignmentState = 'open' | 'done' | 'canceled'

export type MercuryAssignmentInput = {
  /** Stable for a given proposal and plan item, so a replay opens nothing new. */
  assignmentId: string
  botId: string
  title: string
  workstreamId: string | null
  parentAssignmentId: string | null
  acceptance: string[]
  /** Who the assignment answers to: `owner`, `avatar` or `bot:<id>`. Defaults to `owner`. */
  owner?: string
  /** Defaults to the parent's actions, or to every grantable action for a root. */
  permittedActions?: BotAssignmentAction[]
  deadlineAt?: number | null
  budgetRef?: string | null
  kind?: BotAssignmentKind
  /** Defaults to a standing bot carrying it out itself. */
  executor?: BotAssignmentExecutor
  /** For a review: the assignment whose work it judges. */
  reviewOf?: string | null
}

export type MercuryAssignmentRecord = Required<
  Omit<MercuryAssignmentInput, 'owner' | 'permittedActions' | 'deadlineAt' | 'budgetRef'>
> & {
  owner: string
  permittedActions: BotAssignmentAction[]
  deadlineAt: number | null
  budgetRef: string | null
  itemId: string
  state: MercuryAssignmentState
  createdAt: number
}

/** Opening an ID again with the same input returns the record; different input is refused. */
export type MercuryAssignmentPort = {
  open(input: MercuryAssignmentInput): Promise<MercuryAssignmentRecord>
  get(assignmentId: string): Promise<MercuryAssignmentRecord | null>
}
