import type { WorktreeCatalogVersion } from './catalog-version'
import type { PORT_RANGE_EXHAUSTED_WARNING } from './port-block-types'
import type { ExecutionHostId } from '../execution-host'
import type { ArchiveHookOverride, ArchiveHookSkipped } from './archive-hook-removal-gate'
import type { TaskSourceContext } from '../task-source-context'
import type { WorkspaceKey } from '../folder-workspace-types'
import type { TuiAgent } from '../tui-agent'
import type {
  AutomationWorkspaceProvenanceRequest,
  GitPushTarget,
  GitWorktreeInfo,
  WorkspaceLinkedItem,
  WorkspaceAttachment,
  WorkspaceStatus,
  Worktree
} from './types'
import type { WorkspaceLineage, WorktreeLineage, WorktreeLineageWarning } from './lineage-types'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch,
  WorktreeStartupLaunch
} from './launch-types'
import type {
  PreparedCheckoutMissReason,
  PreparedCheckoutOrigin,
  PreparedCheckoutReset,
  WorktreeCreateExecutionHost
} from './create-timing-vocabulary'
import type {
  LocalBaseRefRefreshResult,
  LocalBaseRefUpdateSuggestion,
  WorktreeBaseStatusEvent
} from './base-ref-drift-types'

export type {
  PreparedCheckoutMissReason,
  PreparedCheckoutOrigin,
  PreparedCheckoutReset,
  WorktreeCreateExecutionHost
}

export type SetupDecision = 'inherit' | 'run' | 'skip'

/** The created worktree's shared setup commands, when they differ from what the client approved. */
export type SetupTrustMismatch = { contentHash: string; scriptContent: string }

/** Run a created worktree's setup and default-tab commands the user approved after its create skipped them. */
export type RunApprovedWorktreeSetupArgs = { worktreeId: string; approvedSetupHash: string }

export type RunApprovedWorktreeSetupResult =
  // `unsupported`: the client's host predates the operation. `host_only`: only the host's own app
  // starts reviewed setup, so a paired client or an agent is told to review it there.
  | { status: 'started' | 'not_configured' | 'unsupported' | 'host_only' }
  // The content changed again since the prompt; nothing ran.
  | { status: 'mismatch'; setupTrustMismatch: SetupTrustMismatch }

export type WorktreeCreateTimingPhase = {
  phase: string
  startedAtMs: number
  durationMs: number
}

/** Whether a create reused a prewarmed checkout, and when it did not, which part of
 *  the claim key disagreed. A hit says what reset it needed, who armed it, how long it took
 *  to build and how long it then sat ready before this create claimed it. */
export type PreparedCheckoutOutcome =
  | {
      status: 'hit'
      reset: PreparedCheckoutReset
      origin: PreparedCheckoutOrigin
      buildMs: number
      idleMs: number
    }
  | { status: 'miss'; reason: PreparedCheckoutMissReason }

export type WorktreeCreateTiming = {
  totalDurationMs: number
  phases: WorktreeCreateTimingPhase[]
  preparedCheckout?: PreparedCheckoutOutcome
  executionHost?: WorktreeCreateExecutionHost
  /** Worktrees Git listed after the create, main checkout included; absent when the listing failed. */
  worktreeCount?: number
}

export type CreateSparseCheckoutRequest = {
  directories: string[]
  /** Set when the directories came from a saved preset and the user did not
   *  modify them — recorded on WorktreeMeta so the worktree can show "from
   *  preset X" later. Cleared if the user edited the textarea. */
  presetId?: string
}

/** A reusable per-repo sparse directory list. Saved by the user from the
 *  composer; surfaced again the next time they create a worktree in the same
 *  repo. The MVP scope (no preset) is `presetId === undefined`. */
export type SparsePreset = {
  id: string
  repoId: string
  name: string
  directories: string[]
  createdAt: number
  updatedAt: number
}

export type CreateWorktreeArgs = {
  repoId: string
  name: string
  /** True only when `name` came from Quirky's creature-name generator rather than the user. Gates
   *  name retirement: a generated name is never reissued, but `Quirky`, `Runner` and `Molly` are all
   *  in that pool, so a name the user typed must stay reusable. Defaults to false, which keeps
   *  CLI and automation callers on the pre-retirement behavior. */
  nameWasGenerated?: boolean
  /** Optional user-facing label to persist separately from the git-safe
   *  branch/path seed. Used when a workspace is created from a GitHub or
   *  Linear artifact whose title should remain readable in the sidebar. */
  displayName?: string
  /** Distinguishes user labels from generated artifact titles at creation time. */
  displayNameKind?: 'generated' | 'user'
  baseBranch?: string
  /** Source Control compare target when it differs from the checkout start point. */
  compareBaseRef?: string
  /** Optional git branch to create, separate from the filesystem-safe worktree
   *  name. Used when creating from an existing branch whose local branch name
   *  legitimately contains `/` while the worktree directory must not. */
  branchNameOverride?: string
  branchIntent?: 'reuse' | 'create-new'
  setupDecision?: SetupDecision
  /** SHA-256 of the setup trust content the user approved; hosts run shared setup only if the created worktree's matches. Older clients omit it. */
  approvedSetupHash?: string
  /** Per-create choice; omitted callers use the execution host's saved default. */
  setupOnly?: boolean
  sparseCheckout?: CreateSparseCheckoutRequest
  linkedIssue?: number
  linkedPR?: number
  linkedLinearIssue?: string
  linkedLinearIssueWorkspaceId?: string | null
  linkedLinearIssueOrganizationUrlKey?: string | null
  linkedGitLabIssue?: number
  linkedGitLabMR?: number
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
  linkedTaskSourceContext?: TaskSourceContext | null
  pushTarget?: GitPushTarget
  workspaceStatus?: WorkspaceStatus
  manualOrder?: number
  /** Parent workspace for in-app creates launched from a folder workspace. */
  parentWorkspace?: WorkspaceKey
  /** Agent selected in the create surface. Omitted for blank-shell creates. */
  createdWithAgent?: TuiAgent
  /** Set when the renderer knows this auto-generated branch should be renamed
   *  from the first agent message. */
  pendingFirstAgentMessageRename?: boolean
  /** Optional startup command for callers that want the backend to spawn the
   *  first terminal as soon as the worktree is registered. */
  startup?: WorktreeStartupLaunch
  /** Correlates `createWorktree:progress` events back to a specific pending
   *  creation in the renderer, so concurrent background creates each drive
   *  their own status surface. Omitted by synchronous callers. */
  creationId?: string
  /** Authorizes the host to mint system-owned automation provenance. */
  automationProvenanceRequest?: AutomationWorkspaceProvenanceRequest
}

/** Git's checkout meter during a local create: files written out of the total. */
export type WorktreeCheckoutProgress = {
  percent: number
  completed: number
  total: number
}

/** `createWorktree:progress` payload. `checkout` rides the 'creating' phase;
 *  null means git finished writing files. */
export type CreateWorktreeProgressEvent = {
  creationId?: string
  phase: 'fetching' | 'creating'
  checkout?: WorktreeCheckoutProgress | null
  worktreeId?: string
}

export type AdoptProvisionedRootArgs = CreateWorktreeArgs & {
  runtimeId: string
  executionHostId: ExecutionHostId
  expectedPath: string
  expectedRefHead?: string
}

export type CreateWorktreeResult = {
  /** The catalog this create produced; additive, older hosts omit it. */
  catalogVersion?: WorktreeCatalogVersion
  worktree: Worktree & {
    parentWorktreeId?: string | null
    childWorktreeIds?: string[]
    lineage?: WorktreeLineage | null
    workspaceLineage?: WorkspaceLineage | null
    git?: GitWorktreeInfo
  }
  lineage?: WorktreeLineage | null
  workspaceLineage?: WorkspaceLineage | null
  warnings?: WorktreeLineageWarning[]
  setup?: WorktreeSetupLaunch
  setupReceipt?: {
    requested: 'run' | 'skip' | 'inherit'
    effectiveDecision?: SetupDecision
    hookFound: boolean
    startupPolicy: 'start-immediately' | 'wait-for-setup'
    state: 'running' | 'skipped' | 'not_configured' | 'spawn_failed'
    terminalHandle?: string
  }
  defaultTabs?: WorktreeDefaultTabsLaunch
  /** Setup and default-tab commands were skipped because the created branch's differ from the approved ones. */
  setupTrustMismatch?: SetupTrustMismatch
  warning?: string
  /** The worktree was created without a port block because the host's range is full. */
  portBlockWarning?: typeof PORT_RANGE_EXHAUSTED_WARNING
  baseFallback?: WorktreeCreateBaseFallback
  initialBaseStatus?: WorktreeBaseStatusEvent
  localBaseRefRefresh?: LocalBaseRefRefreshResult
  localBaseRefUpdateSuggestion?: LocalBaseRefUpdateSuggestion
  startupTerminal?: {
    spawned: boolean
    handle?: string
    tabId?: string
    paneKey?: string | null
    ptyId?: string | null
    surface?: 'visible' | 'background'
  }
  timing?: WorktreeCreateTiming
}

export type WorktreeCreateBaseFallback = {
  requestedRef: string
  localRef: string
}

export type PreservedWorktreeBranch = {
  branchName: string
  head?: string
  /** Set when the branch was created to hold a detached checkout's unpushed commits. */
  reason?: 'detached-commits'
}

export type WorktreeBranchDeleteOutcome =
  | 'deleted'
  | 'skipped'
  | 'preserved'
  | 'checked-out'
  | 'not-found'
  | 'detached'

export type RemoveWorktreeResult = {
  /** The catalog this removal produced; additive, older hosts omit it. */
  catalogVersion?: WorktreeCatalogVersion
  /** Whether the worktree's local branch was deleted. Additive, older hosts omit it. */
  branchDeleted?: boolean
  /** Why the local branch was deleted or kept. Additive, older hosts omit it. */
  branchDeleteOutcome?: WorktreeBranchDeleteOutcome
  /** Non-fatal host warning returned on removal. Additive, older hosts omit it. */
  warning?: string
  /** The detached HEAD whose unpushed commits could not be saved on a branch; `warning` holds the
   *  recovery command. Additive, older hosts omit it. */
  unsavedDetachedHead?: string
  preservedBranch?: PreservedWorktreeBranch
  nestedPreservedBranches?: (PreservedWorktreeBranch & { worktreeId: string })[]
  /** Present only when a FAILED archive hook was explicitly waived for this removal (#19334). */
  archiveHookOverride?: ArchiveHookOverride
  /** Present when a configured archive script ran and succeeded before deletion. */
  archiveHookRan?: true
  /** Present when the repo has an archive hook that was not attempted before deletion finished. */
  archiveHookSkipped?: ArchiveHookSkipped
  /** The host accepted the removal and is still deleting the checkout. Sent only to clients that
   *  cannot show a removal in progress; the others get the reply when the delete has finished. */
  removing?: true
}

/** What a removal reports about the repo's archive hook. */
export type ArchiveHookRemovalFields = Pick<
  RemoveWorktreeResult,
  'archiveHookOverride' | 'archiveHookRan' | 'archiveHookSkipped'
>

export type ForceDeleteWorktreeBranchResult = {
  deleted: true
}
