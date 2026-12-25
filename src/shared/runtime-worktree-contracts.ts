import type { SmartTier } from './sidebar-list/sort-stamps'
import type { DictationTerm } from './speech/dictation/dictation-dictionary'
import type { AgentStatusState, AgentType, AgentWorkingMode } from './agent-status-types'
import type { AgentMainAgentStatus } from './main-agent-status'
import type { ProgramStatusFacet } from './program-status/facet'
import type { CheckStatus } from './github/pull-request-types'
import type { AgentChildWorkView } from './agent-status-child-work-view'
import type { StructuredAgentId } from './agent-session-provider-handle'
import type { AgentSubagentSnapshot } from './agent-status-subagent-snapshot'
import type { RuntimeTerminalInteractiveWait } from './runtime-terminal-contracts'
import type { BaseRefSearchResult, Repo } from './repo-types'
import type { CreateWorktreeResult, RemoveWorktreeResult } from './worktree/create-types'
import type {
  WorkspaceLineage,
  WorktreeLineage,
  WorktreeLineageWarning
} from './worktree/lineage-types'
import type { LoopWorktreeSummary } from './fork-loops/loop-types'
import type { RuntimeListingHostScope } from './runtime-listing-host-scope'
import type { GitWorktreeInfo, Worktree } from './worktree/types'
import type { WorkspaceStatusWarning } from './workspace-status-warning'
import type { UnreadSource } from './worktree/unread-source'
import type { WorktreePortBlock } from './worktree/port-block-types'
import type { WorktreeStatus } from './worktree-status-rollup'

/** The flag was saved but putting the worktree to sleep failed. */
export type WorktreeArchiveWarningCode = 'archive_sleep_failed'

export type RuntimeWorktreeSetResult = {
  worktree: RuntimeWorktreeRecord
  /** Older hosts omit warnings; metadata writes still succeed. Hosts with `worktree-archive-sleeps.v1`
   *  may also send bare `WorktreeArchiveWarningCode` strings here. */
  warnings?: (WorkspaceStatusWarning | WorktreeArchiveWarningCode)[]
}

export type RuntimeWorktreeAgentRow = {
  paneKey: string
  /** A handle joined to a connected PTY on this host; older hosts omit it. */
  terminalHandle?: string
  parentPaneKey: string | null
  state: AgentStatusState
  workingMode?: AgentWorkingMode
  agentType: AgentType | null
  /** A structured chat row. Optional on the wire: only readers that opted in get it. */
  chatProvider?: true
  /** The agent running a chat row. Sent with `chatProvider`, and the only name for the engine
   *  once `agentType` is rewritten to `'chat'`. */
  engine?: StructuredAgentId
  model?: string
  prompt: string
  taskTitle: string | null
  displayName: string | null
  lastAssistantMessage: string | null
  toolName: string | null
  toolInput: string | null
  interrupted: boolean
  /** The main agent's own state, verdict and clock, sent whenever the host row has one, including
   *  while subagents hold the row `working`. Optional on the wire: old hosts never send it, and a
   *  reader without it falls back to `interrupted`. */
  mainAgent?: AgentMainAgentStatus
  agentWait?: RuntimeTerminalInteractiveWait | null
  stateStartedAt: number
  updatedAt: number
  /** Native canonical views win over the CLI roster, including an explicit empty list. */
  children?: AgentChildWorkView[]
  subagents?: AgentSubagentSnapshot[]
  /** The host's freshness verdict; child clocks cannot be compared with the phone's clock. */
  subagentObservation?: 'live' | 'unverifiable'
  restoredUnconfirmed?: boolean
  /** The structured session host still runs this row's provider child, so it is fresh regardless
   *  of age. Optional on the wire: old hosts never send it. */
  structuredHostOwned?: true
  /** A connected PTY backs the row, so a stale row reads "No update in …" rather than idle. Old hosts omit this. */
  hasLivePty?: true
  /** The program's own OSC 7501 report; never decides `state`. Optional: old hosts never send it. */
  programStatus?: ProgramStatusFacet
}

export type RuntimeWorktreePsSummary = {
  workspaceKind?: 'git' | 'folder-workspace'
  worktreeId: string
  repoId: string
  loop?: LoopWorktreeSummary
  hostId?: Worktree['hostId']
  terminalPlatform?: NodeJS.Platform
  repo: string
  path: string
  branch: string
  isArchived: boolean
  isMainWorktree: boolean
  hasHostSidebarActivity: boolean
  worktreeInstanceId?: string
  lineageWorktreeInstanceId?: string
  parentWorktreeInstanceId?: string
  parentWorktreeId: string | null
  childWorktreeIds: string[]
  displayName: string
  workspaceStatus: string
  sortOrder: number
  manualOrder?: number
  lastActivityAt?: number
  /** The owning host's Smart stamps (sidebar-list/sort-stamps.ts); absent tier is Rest. */
  smartTier?: SmartTier
  smartAt?: number
  /** Set by a host that writes sort stamps: clients sort Recent and Smart by them alone. */
  sortedByStamps?: true
  createdAt?: number
  creatorProvenance?: Worktree['creatorProvenance']
  linkedIssue: number | null
  /** The cached PR the desktop's PR lanes read, else a linked number with state UNCACHED_LINKED_PR_STATE. Old hosts omit title/url/checks. */
  linkedPR: {
    number: number
    state: string
    title?: string
    url?: string
    checksStatus?: CheckStatus
  } | null
  linkedLinearIssue: string | null
  linkedGitLabMR: number | null
  linkedGitLabIssue: number | null
  linkedItems?: Worktree['linkedItems']
  comment: string
  isPinned: boolean
  isActive: boolean
  unread: boolean
  /** Why `unread` is set; null while read. Absent from hosts that do not record it. */
  unreadSource?: UnreadSource | null
  /** Host-catalog tag names, sorted. Absent from hosts without tag support, which is not empty. */
  tags?: string[]
  /** Tags it matches through its project or groups, not its own; absent when none or from older hosts. */
  inheritedTags?: string[]
  /** See `Worktree.portBlock`. Absent from hosts without port blocks. */
  portBlock?: WorktreePortBlock | null
  liveTerminalCount: number
  hasAttachedPty: boolean
  /**
   * Terminals whose host lost contact; they are not in `liveTerminalCount`, and not exited either.
   * Always sent by current hosts, 0 included; absent only from hosts that predate the field.
   */
  unverifiableTerminalCount?: number
  lastOutputAt: number | null
  preview: string
  status: RuntimeWorktreeStatus
  /** Optional discriminator for a working workspace; older clients fall back to ordinary working. */
  workingMode?: AgentWorkingMode
  /** The desktop sidebar dot, including failed/interrupted/unconfirmed; older hosts omit it. */
  sidebarStatus?: WorktreeStatus
  agents: RuntimeWorktreeAgentRow[]
  /** See `Worktree.removing`; sent only to clients that advertise background removal. */
  removing?: true
  /** See `GitWorktreeInfo.removalError`. */
  removalError?: string
  /** Workspace options row facts, from the host's own predicates (workspace-kinds). Older hosts
   *  send none. `defaultBranch` is always sent by newer hosts; absent, a reader keeps its own
   *  guess. The others are sent only when true; absent reads "not that kind", so the row shows. */
  defaultBranch?: boolean
  automationCreated?: true
  /** The automation's name when it made the row; older hosts send only `automationCreated`. */
  automationName?: string
  cliCreated?: true
  detachedHead?: true
  /** This host calls the row another client's ("Hide other-client workspaces"); sent only to its
   *  own phone, which applies the filter value it shares with this host. */
  desktopOtherClient?: true
}

export type RuntimeGitLocalBranches = {
  current: string | null
  branches: string[]
}

export type RuntimeSpeechModelSummary = {
  id: string
  label: string
  provider: 'local' | 'openai'
  sizeBytes: number | null
  recommended: boolean
  status: 'ready' | 'not-downloaded' | 'downloading' | 'extracting' | 'error'
  progress: number | null
}

export type RuntimeSpeechSetupState = {
  enabled: boolean
  selectedModelId: string
  dictationMode: 'toggle' | 'hold'
  /** Toggle plus hold-to-record is Auto. */
  dictationHoldToRecord: boolean
  /** Phones that recognize speech themselves clean their own text by this switch. */
  removeFillerWords: boolean
  /** Seconds of silence that end a tap-started dictation; null never. Absent from older hosts (60). */
  stopAfterSilenceSeconds?: number | null
  /** ...and spell these terms, repo terms first; absent from older hosts. */
  dictationTerms?: DictationTerm[]
  models: RuntimeSpeechModelSummary[]
}

export type RuntimeGitCheckoutResult = {
  ok: true
  branch: string
}

/** A linked PR the host has no cached state for: it shows a badge but, like desktop, sits in the In progress lane. */
export const UNCACHED_LINKED_PR_STATE = 'unknown'

export type RuntimeWorktreeStatus = 'active' | 'working' | 'permission' | 'done' | 'inactive'

export type RuntimeWorktreeRecord = Worktree & {
  parentWorktreeId: string | null
  childWorktreeIds: string[]
  lineage: WorktreeLineage | null
  workspaceLineage?: WorkspaceLineage | null
  git: GitWorktreeInfo
  /** Tags it matches through its project or groups, not its own; absent when none or from older hosts. */
  inheritedTags?: string[]
}

export type RuntimeWorktreeCreateResult = {
  worktree: RuntimeWorktreeRecord
  lineage: WorktreeLineage | null
  workspaceLineage?: WorkspaceLineage | null
  warnings: WorktreeLineageWarning[]
  warning?: string
  portBlockWarning?: CreateWorktreeResult['portBlockWarning']
  startupTerminal?: CreateWorktreeResult['startupTerminal']
  agentTerminalHandle?: string
}

export type RuntimeWorktreeRemoveResult = RemoveWorktreeResult & {
  removed: boolean
  warning?: string
}

export type RuntimeWorktreePsResult = {
  worktrees: RuntimeWorktreePsSummary[]
  totalCount: number
  truncated: boolean
  /** Absent from hosts that predate the field; treat that scope as unverifiable. */
  hostScope?: RuntimeListingHostScope
}

export type RuntimeWorktreePsSnapshotResult = RuntimeWorktreePsResult & { snapshotId: string }

export type RuntimeWorktreePsUnchangedResult = {
  unchanged: true
  snapshotId: string
}

/** Rows the caller already holds under `baseSnapshotId` arrive as their index in that catalog. */
export type RuntimeWorktreePsRowDeltaResult = Omit<RuntimeWorktreePsResult, 'worktrees'> & {
  snapshotId: string
  baseSnapshotId: string
  rowsFromBase: (number | RuntimeWorktreePsSummary)[]
}

export type RuntimeWorktreePsConditionalResult =
  | RuntimeWorktreePsSnapshotResult
  | RuntimeWorktreePsUnchangedResult
  | RuntimeWorktreePsRowDeltaResult

export type RuntimeRepoList = { repos: Repo[] }

export type RuntimeRepoSearchRefs = {
  refs: string[]
  refDetails?: BaseRefSearchResult[]
  truncated: boolean
}

export type RuntimeWorktreeListResult = {
  worktrees: RuntimeWorktreeRecord[]
  totalCount: number
  truncated: boolean
  /** Absent from hosts that predate the field; treat that scope as unverifiable. */
  hostScope?: RuntimeListingHostScope
}
