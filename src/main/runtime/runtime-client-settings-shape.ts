// What a paired client reads and may write of this host's settings.

import type { GlobalSettings } from '../../shared/global-settings-types'
import type { HostOwnedSettings } from '../../shared/host-owned-settings'
import type { ExecutionHostId } from '../../shared/execution-host'
import type { WorkspaceCleanupRules } from '../../shared/workspace-cleanup-policy'
import type { SourceControlAiActionDefaults } from '../../shared/source-control-ai-actions'
import type { NativeChatWorkDetail } from '../../shared/native-chat-appearance-settings'

export type RuntimeClientSettings = Pick<
  GlobalSettings,
  | 'defaultTuiAgent'
  | 'newWorkspaceSetupOnly'
  | 'disabledTuiAgents'
  | 'agentCmdOverrides'
  | 'agentDefaultArgs'
  | 'agentDefaultEnv'
  | 'agentLaunchDefaults'
  | 'agentStatusHooksEnabled'
  | 'terminalCopyTrimsGutter'
  | 'defaultTaskSource'
  | 'defaultTaskViewPreset'
  | 'visibleTaskProviders'
  | 'defaultRepoSelection'
  | 'defaultLinearTeamSelection'
  | 'githubProjects'
  | 'experimentalNewWorktreeCardStyle'
  | 'defaultAgentOpensChat'
  | 'newChatEngine'
  | 'compactWorktreeCards'
  | 'minimaxGroupId'
  | 'minimaxUsageModels'
  | 'minimaxEndpoint'
  | 'zcodePlanSite'
  | 'prBotAuthorOverrides'
  | 'worktreeVisibilityDefaults'
  | 'machineName'
  | 'nativeChatPermissionMode'
  | 'nativeChatAutoName'
  | 'nativeChatQueueFollowUps'
  | 'nativeChatUnsharedSkills'
  | 'agentNativeChatPermissionModes'
  | 'consultPeers'
  | 'consultBudgetPerMessage'
  | 'debateDefaultRounds'
> &
  HostOwnedSettings & {
    terminalScrollbackRows?: GlobalSettings['terminalScrollbackRows']
    terminalWordSeparator?: GlobalSettings['terminalWordSeparator']
    /** Always set; older hosts omit it, so clients must not write it to them (settings.update is strict). */
    workspaceCleanupPolicy: WorkspaceCleanupRules
    /** Always set by hosts that sweep chat history; older hosts omit it. */
    deleteAgentTranscriptsWithWorkspace?: boolean
    /** How settled work runs start in this host's chats. Always set by hosts that store it; older
     *  hosts omit it, so clients keep their local default and never write it to them. */
    nativeChatWorkDetail?: NativeChatWorkDetail
    /** Older clients still read these; none is persisted or accepted as an update. */
    experimentalNativeChat?: boolean
    openAgentTabsInChatByDefault?: boolean
    experimentalStructuredNativeChat?: boolean
    hostSettingOverrides: RuntimeHostDisplayLabelOverrides
    sourceControlAi: RuntimeClientSourceControlAi
  }

/** The saved per-action launch recipes (agent, prompt template, agent args), already migrated. */
export type RuntimeClientSourceControlAi = { actions: SourceControlAiActionDefaults }

/** Safe paired projection: host labels only; filesystem defaults stay host-private. */
export type RuntimeHostDisplayLabelOverrides = Partial<
  Record<ExecutionHostId, { displayLabel: string }>
>

export type RuntimeClientSettingsUpdate = Pick<
  Partial<GlobalSettings>,
  | 'agentStatusHooksEnabled'
  | 'defaultTuiAgent'
  | 'disabledTuiAgents'
  | 'agentDefaultArgs'
  | 'agentDefaultEnv'
  | 'defaultTaskSource'
  | 'defaultTaskViewPreset'
  | 'visibleTaskProviders'
  | 'defaultRepoSelection'
  | 'defaultLinearTeamSelection'
  | 'githubProjects'
  | 'experimentalNewWorktreeCardStyle'
  | 'compactWorktreeCards'
  | 'minimaxGroupId'
  | 'minimaxUsageModels'
  | 'minimaxEndpoint'
  | 'zcodePlanSite'
  | 'prBotAuthorOverrides'
  | 'worktreeVisibilityDefaults'
  | 'machineName'
  | 'nativeChatPermissionMode'
  | 'nativeChatAutoName'
  | 'workspaceCleanupPolicy'
  | 'deleteAgentTranscriptsWithWorkspace'
  | 'nativeChatUnsharedSkills'
  | 'defaultAgentOpensChat'
  | 'debateDefaultRounds'
> &
  Partial<HostOwnedSettings> & {
    /** `null` clears it, so the host picks the first runnable engine. */
    newChatEngine?: GlobalSettings['newChatEngine'] | null
    /** Merged into the stored chat appearance; every other appearance key stays as saved. */
    nativeChatWorkDetail?: NativeChatWorkDetail
  }
