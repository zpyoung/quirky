import type { AgentLaunchPreferences } from '../../shared/agent-session-host-authority'
import type { AgentLaunchOverrides } from '../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { CreateWorktreeArgs } from '../../shared/worktree/create-types'
import type {
  AutomationWorkspaceProvenance,
  CliWorkspaceProvenance,
  GitPushTarget,
  WorkspaceLinkedItem,
  WorkspaceAttachment,
  Worktree
} from '../../shared/worktree/types'
import type { TuiAgent } from '../../shared/tui-agent'
import type { WorktreeStartupLaunch } from '../../shared/worktree/launch-types'
import type { TaskSourceContext } from '../../shared/task-source-context'
import type { WorktreeStartupDraftPaste } from './runtime-worktree-agent-startup'
import type { RuntimeNavigationTarget } from '../../shared/runtime-navigation'
import type { RuntimeRepoSelector } from './runtime-repo-selector'

export type RuntimeManagedWorktreeCreateArgs = {
  repoSelector: RuntimeRepoSelector
  name: string
  nameWasGenerated?: boolean
  navigation?: RuntimeNavigationTarget
  baseBranch?: string
  compareBaseRef?: string
  branchNameOverride?: string
  branchIntent?: CreateWorktreeArgs['branchIntent']
  linkedIssue?: number | null
  linkedPR?: number | null
  linkedLinearIssue?: string
  linkedLinearIssueWorkspaceId?: string | null
  linkedLinearIssueOrganizationUrlKey?: string | null
  linkedGitLabMR?: number | null
  linkedGitLabIssue?: number | null
  linkedWorkItem?: WorkspaceLinkedItem | null
  linkedItems?: WorkspaceAttachment[]
  tags?: string[]
  linkedTaskSourceContext?: TaskSourceContext | null
  comment?: string
  displayName?: string
  displayNameKind?: CreateWorktreeArgs['displayNameKind']
  workspaceStatus?: string
  manualOrder?: number
  nestWorkspaces?: boolean
  refreshLocalBaseRefOnWorktreeCreate?: boolean
  localBaseRefSuggestionDismissed?: boolean
  sparseCheckout?: { directories: string[]; presetId?: string }
  pushTarget?: GitPushTarget
  runHooks?: boolean
  activate?: boolean
  setupDecision?: 'run' | 'skip' | 'inherit'
  /** SHA-256 of the setup content the client approved; see CreateWorktreeArgs. */
  approvedSetupHash?: string
  setupOnly?: boolean
  /** Main-internal: only Git's files. No links, copied files, setup script or first terminals. */
  bare?: boolean
  /** Main-internal: the new worktree's identity, for a caller that must know it before the create. */
  instanceId?: string
  awaitTerminalProvisioning?: boolean
  observeSetupCompletion?: boolean
  /** Main-internal: whoever creates it works in it alone, so no default tab and no shell opens. */
  opensNoTabs?: true
  /** Main-internal: paths other worktrees link to are copied, so nothing done here reaches them. */
  copiesLinkedPaths?: true
  createdWithAgent?: TuiAgent
  /** Transient intent: this create will be followed by an agent chat surface. */
  promisedAgentChat?: boolean
  /** Keys the host's in-progress creation; minted when the caller sends none. */
  creationId?: string
  /** Main-internal launch registration before catalog notification or activation. */
  onWorkspaceCreated?: (worktreeId: string) => void
  startupAgent?: TuiAgent
  terminalImageViewerSupported?: boolean
  startupLaunchPreferences?: AgentLaunchPreferences
  startupLaunchOverrides?: AgentLaunchOverrides
  startupPrompt?: string
  /** Main-internal: set by a caller that delivers an uncarried `startupPrompt` itself, so the text
   *  rides only a typed line that can carry it; reports whether it did. */
  onStartupPromptCarry?: (carried: boolean) => void
  /** Per-launch inputs used when `startupAgent` is the created terminal surface. */
  startupAgentArgs?: string | null
  /** Main-internal: an automation's saved extras, merged over the startup agent's arguments. */
  startupExtraAgentArgs?: string
  startupCwd?: string
  /** The surface behind a host-built startup agent (`startupAgent` or `startupDraft`). */
  startupLaunchSource?: string
  /** A caller-minted `tabId:leafId` for the startup terminal's pane. */
  startupPaneKey?: string
  /** Account routing env merged over the startup agent's own env. */
  startupAccountEnv?: Record<string, string>
  pendingFirstAgentMessageRename?: boolean
  automationProvenance?: AutomationWorkspaceProvenance
  /**
   * Host-side only, never on the wire: lets an offline create from a remote base use the local
   * branch it names. Only creates a person initiated opt in.
   */
  allowLocalBaseFallback?: boolean
  cliProvenance?: CliWorkspaceProvenance
  creatorProvenance?: Worktree['creatorProvenance']
  startup?: WorktreeStartupLaunch
  startupDraft?: string
  /** Main-internal: the agent a launch already chose for `startupDraft`, so the create does not
   *  choose again. Steers only the draft; `createdWithAgent` stays what the caller asked for. */
  startupDraftAgent?: TuiAgent
  startupDraftPaste?: WorktreeStartupDraftPaste
  lineage?: {
    parentWorkspace?: string
    parentWorkspaceOrigin?: 'manual'
    envParentWorkspace?: string
    parentWorktree?: string
    cwdParentWorktree?: string
    noParent?: boolean
    callerTerminalHandle?: string
    comment?: string
    orchestrationContext?: {
      parentWorktreeId?: string
      orchestrationRunId?: string
      taskId?: string
      coordinatorHandle?: string
    }
  }
}
