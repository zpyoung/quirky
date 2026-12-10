import type {
  AgentJournalItemBody,
  AgentJournalItemIdentity,
  AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import type {
  AgentJournalBrainstormStateItem,
  AgentJournalBrainstormStepItem
} from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import type { JournalResolvedItem } from '../agent-session-journal/journal-item-appender'
import type { JournalItemAppendOptions } from '../agent-session-journal/journal-store-contracts'
import type { StructuredAgentTurnHost } from '../../runtime/orchestration/send-agent-turn'
import type { BrainstormSessionRecord, BrainstormSessionStore } from './brainstorm-session-store'

/** The part of a session's journal the brainstorm reads and writes. */
export type BrainstormJournal = {
  cursor(): { sequence: number }
  item(itemId: string): Pick<AgentJournalRenderItem, 'turnScope'> | null
  runningTurn(): { item: { itemId: string } } | null
  newestTurn(): { turnId: string; state: string } | null
  visitItems(visit: (itemId: string, sequence: number, body: AgentJournalItemBody) => void): void
  appendItem(
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    options: JournalItemAppendOptions
  ): Promise<unknown>
  appendResolvedItem?(
    resolve: () => JournalResolvedItem | null,
    options: JournalItemAppendOptions
  ): Promise<unknown>
}

/** Where a session's agent runs, as the host resolved it. */
export type BrainstormWorkspace = {
  path: string
  kind: 'git' | 'folder'
  /** The agent id the chat runs, e.g. `claude`, `codex`, `opencode`. */
  agent: string
  workspaceId: string
}

/** What a hand-off or a resume asks `agent.launch` to start. */
export type BrainstormLaunchRequest = {
  agent: string
  /** The worktree to start in, or the workspace to branch a new worktree from. */
  target:
    | { kind: 'existing'; workspaceId: string }
    | { kind: 'create-worktree'; workspaceId: string }
  prompt: string
  /** Minted by the caller so the read-only gate binds before the agent's first tool call. */
  sessionId?: string
  sessionOptions?: Record<string, string>
}

export type BrainstormLaunched = { sessionId: string; worktreeId: string }
export type BrainstormAgentLaunch = (
  request: BrainstormLaunchRequest
) => Promise<BrainstormLaunched>

/** The chat's permission mode, which Claude's `canUseTool` gate only sees in `ask`. */
export type BrainstormPermissionModes = {
  read(sessionId: string): string | undefined
  set(sessionId: string, mode: string): Promise<void>
}

export type StructuredAgentSessionBrainstormsDeps = {
  turnHost: StructuredAgentTurnHost
  callerKey: string
  fence: (sessionId: string) => number
  agentLaunch: BrainstormAgentLaunch
  journal: (sessionId: string) => Promise<BrainstormJournal>
  /** The chat's journal when this host holds it in memory, read without waiting. */
  heldJournal?: (sessionId: string) => Pick<BrainstormJournal, 'visitItems'> | undefined
  workspace: (sessionId: string) => Promise<BrainstormWorkspace | null>
  /** The folder the agent may write in during a read-only brainstorm. */
  scratchDir: (sessionId: string) => string
  permissionModes: BrainstormPermissionModes
  /** Whether the quirk plugin's skills resolve for this directory. */
  hasQuirkSkills: (cwd: string) => Promise<boolean>
  /** Restarts a stopped chat's agent through the same-agent restart path. */
  restartAgent: (sessionId: string) => Promise<void>
  logger: StructuredAgentSessionLogger
  now?: () => number
  newId?: () => string
  store?: BrainstormSessionStore
}

export type ActiveBrainstorm = {
  sessionId: string
  dir: string
  session: BrainstormSessionRecord
  state: AgentJournalBrainstormStateItem
  steps: Map<string, AgentJournalBrainstormStepItem>
  workspace: BrainstormWorkspace
  /** Consecutive agent turns that ended with no step open. In memory only. */
  turnsWithoutStep: number
  /** The newest journal sequence already scanned for failures and Codex changes. */
  scannedSequence: number
}

export type BrainstormStartInput = {
  idea: string
  instructions: string
  /** The owner's operation id; a start that repeats it is answered with the brainstorm it began. */
  operationId?: string
  /** Throws to refuse a start that is not a repeat; a repeat is answered before it runs. */
  admit?: () => void
}

export type BrainstormStartResult =
  | { ok: true; brainstormId: string; slug: string }
  | { ok: false; reason: 'already-active' | 'unwritable' | 'no-workspace' }

export type BrainstormPostStepResult =
  | { ok: true; stepId: string }
  | { ok: false; reason: 'invalid-step'; error: string; field: string }
  | { ok: false; reason: 'no-brainstorm' | 'step-open' }

export type BrainstormOwnerActionResult =
  | { ok: true; threadId?: string; sessionId?: string }
  | { ok: false; reason: 'stale-step' | 'no-brainstorm' | 'not-open' }

export type BrainstormMutationRefusal = { ok: false; reason: 'no-brainstorm' | 'not-open' }

/** The agent tried to change confirmed decisions the owner has not approved a change to. */
export type BrainstormDecisionRefusal = {
  ok: false
  reason: 'decision-confirmed'
  decisionIds: string[]
}

/** What the agent may hand `ownerAction` that the owner's action itself does not carry. */
export type BrainstormOwnerContext = {
  /** The owner's current standing instructions, for an agent that starts over on resume. */
  instructions?: string
}
