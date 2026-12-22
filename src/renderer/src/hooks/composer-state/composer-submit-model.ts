import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import type { QuickSubmitOptions } from './quick-creation-request'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import type { SetupDecision } from '../../../../shared/worktree/create-types'
import type { WorkspaceIntentName } from '../../../../shared/workspace-name'
import type { LinkedWorkItemSummary } from '@/lib/new-workspace'
import type { WorktreeCreationRequest } from '@/lib/pending-worktree-creation'
import type { PendingSmartGitHubSubmitResolution } from './source-selection-decisions'
import type { ComposerCreateHandoff } from '@/lib/composer-create-handoff'

type SmartCreateNames = {
  workspaceName: string
  displayName: string | undefined
}

export type QuickSubmitSource = {
  submitLinkedWorkItem: LinkedWorkItemSummary | null
  agent: StructuredAgentId | null
  submitLinkedIssueNumber: number | null
  submitLinkedPR: number | null
  submitTitleName: WorkspaceIntentName | null
  nameIsAutoManaged: boolean
  smartGitHubCreateNames: SmartCreateNames
  workspaceName: string
  nameWasGenerated: boolean
  smartSubmitBaseBranch: string | undefined
  submitCompareBaseRef: string | undefined
  submitPushTarget: GitPushTarget | undefined
  submitBranchNameOverride: string | undefined
}

export type PreparedQuickSubmit = QuickSubmitSource & {
  effectiveSetupDecision: SetupDecision
  hookPreparation: WorktreeCreationRequest['hookPreparation']
  linkedLinearIssue: string | undefined
  linkedLinearIssueWorkspaceId: string | undefined
  linkedLinearIssueOrganizationUrlKey: string | undefined
  effectiveBranchNameOverride: string | undefined
  submitBaseBranch: string | undefined
  createDisplayName: string | undefined
  pendingFirstAgentMessageRename: boolean
  trimmedNote: string
}

export type ComposerSubmitModel = {
  executeQuickCreation: (
    resolution: PendingSmartGitHubSubmitResolution,
    requestedAgent: StructuredAgentId | null,
    workspaceNameSeed: string,
    workspaceRunContext: WorktreeCreationRequest['workspaceRunContext'],
    repoId: string,
    options?: QuickSubmitOptions,
    handoff?: ComposerCreateHandoff
  ) => Promise<void>
  prepareQuickSubmit: (
    resolution: PendingSmartGitHubSubmitResolution,
    requestedAgent: StructuredAgentId | null,
    workspaceNameSeed: string,
    isCancelled?: () => boolean
  ) => Promise<PreparedQuickSubmit | null>
  prepareQuickSubmitSource: (
    resolution: PendingSmartGitHubSubmitResolution,
    requestedAgent: StructuredAgentId | null,
    workspaceNameSeed: string
  ) => QuickSubmitSource | null
  resetForNextCreate: () => void
  submitQuick: (agent: StructuredAgentId | null, options?: QuickSubmitOptions) => Promise<void>
  submitFolderTarget: (
    requestedAgent: StructuredAgentId | null,
    options?: QuickSubmitOptions
  ) => Promise<void>
}
