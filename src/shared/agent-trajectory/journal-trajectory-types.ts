import type {
  TrajectoryAttemptReference,
  TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import type { AgentJournalPosition } from '../agent-session-journal-types'

export const JOURNAL_TRAJECTORY_AGENTS = ['codex', 'claude'] as const
export type JournalTrajectoryAgent = (typeof JOURNAL_TRAJECTORY_AGENTS)[number]

export const JOURNAL_ROW_LIMIT = 5_000
export const JOURNAL_STRETCH_LIMIT = 1_024
export const JOURNAL_TURN_FILE_LIMIT = 256
export const JOURNAL_READ_EDIT_LIMIT = 8_192
export const JOURNAL_ID_LIMIT = 16_384

/** Must not change for a session: every event repeats it. */
export type JournalTrajectoryScope = {
  project: string
  host: string
  session: string
  run: string
}

/** The rows one agent's context covers, from `from` to the next stretch. */
export type JournalStretch = {
  /** `start`, or the row or rewind that opened it. */
  key: string
  from: AgentJournalPosition
  agent: string | null
  /** Null when the rows read so far don't prove which attempt this is. */
  attempt: string | null
  segment: string | null
  /** The rows were copied from the chat this one was forked from. */
  copied: boolean
}

/** What a later read needs to place rows without reading the journal again. Plain JSON. */
export type JournalLineage = {
  epoch: string
  /** How often history had been replaced by then. */
  rewinds: number
  /** The last place that was read. */
  through: AgentJournalPosition
  stretches: JournalStretch[]
}

export type JournalHistory =
  /** The rows begin where the chat begins. `agent` ran it first. */
  | { from: 'start'; agent: string }
  /** `lost` when rows after that read can't be delivered. */
  | { from: 'lineage'; lineage: JournalLineage; lost?: boolean }
  /** Nothing before these rows is known. `agent` is null when that isn't known either. */
  | { from: 'unknown'; agent: string | null }

export type JournalTrajectoryInput = {
  scope: JournalTrajectoryScope
  /** The journal cursor's epoch. */
  epoch: string
  /** Journal rows as the host holds them. Validated here. */
  items: readonly unknown[]
  history: JournalHistory
  /** Every rewind and every undo of one, oldest first and never shortened. `after` is the last row
   *  of the history it left behind. */
  rewinds?: readonly { id: string; after: string | null }[]
  /** For a chat that was forked. `copiedThrough` is its last copied row. */
  fork?: { parent: TrajectoryAttemptReference | null; copiedThrough: string | null }
  /** Agents whose work another stream already reports. */
  coveredAgents?: 'all' | readonly string[]
  /** Rows deleted since `lineage` was returned. */
  removed?: readonly string[]
  producerVersion?: string
}

export type JournalGapReason =
  | 'background_work'
  | 'child_group'
  | 'copied_from_parent'
  | 'covered_elsewhere'
  | 'embedded_call'
  | 'file_limit'
  | 'fork_boundary_unknown'
  | 'fork_parent_unknown'
  | 'history_lost'
  | 'history_replaced'
  | 'history_unknown'
  | 'parent_attempt_unknown'
  | 'provider_retry_unlinked'
  | 'resume_target_unknown'
  | 'rewind_boundary_unknown'
  | 'row_limit'
  | 'shortened_row'
  | 'stretch_limit'
  | 'unplaced_answer'
  | 'unreadable_row'
  | 'unsupported_agent'

export type JournalGap = { reason: JournalGapReason; count: number }

export type JournalTrajectory = {
  events: TrajectoryEvent[]
  /** Pass it as `history` to the next read. */
  lineage: JournalLineage
  gaps: JournalGap[]
  /** Index in `items` to continue from with `lineage`, or null when all were read. */
  next: number | null
}
