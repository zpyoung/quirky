import { randomUUID } from 'node:crypto'
import type { Repo } from '../../../../shared/repo-types'
import { getProjectHostSetupWorktreeMeta } from '../../../../shared/project-host-setup-lookup'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Store } from '../../../persistence/loading-store/store'
import type { CreateWorktreeArgsWithSystemProvenance } from '../ipc-context-schemas'
import { getFolderWorkspaceInstanceId, mergeFolderWorkspace } from '../folder-workspace-model'
import { resolveWorktreeCreateDisplayNameRequest } from '../../worktree-display-name'
import { hostWorktreeTargetForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { PORT_RANGE_EXHAUSTED_WARNING } from '../../../../shared/worktree/port-block-types'
import {
  ensureWorktreePortBlock,
  isPortRangeExhausted
} from '../../../ports/workspace-port-block-assignment'
import { prepareFolderWorkspaceSetup } from '../../../folder-workspace-hooks'
import { workspaceCreateTagFields } from '../../../workspace-create-tags'

export async function createFolderWorkspace(
  args: CreateWorktreeArgsWithSystemProvenance,
  repo: Repo,
  store: Store
): Promise<CreateWorktreeResult> {
  const now = Date.now()
  const instanceId = randomUUID()
  const worktreeId = getFolderWorkspaceInstanceId(repo, instanceId)
  const displayNameRequest = resolveWorktreeCreateDisplayNameRequest(
    args.displayName,
    args.displayNameKind,
    args.name,
    args.cliProvenance?.kind === 'created-by-cli',
    args.nameWasGenerated === true
  )
  const target = hostWorktreeTargetForRepo(worktreeId, repo)
  const persistedMeta = store.setWorktreeMeta(target, {
    instanceId,
    ...(store.getProjectHostSetups
      ? getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
      : {}),
    displayName: displayNameRequest.value || args.name,
    ...(displayNameRequest.kind === 'user' && displayNameRequest.value
      ? { displayNameIsPinned: true }
      : {}),
    lastActivityAt: now,
    createdAt: now,
    quirkyCreatedAt: now,
    quirkyCreationSource: 'desktop',
    creatorProvenance: { kind: 'host' },
    ...(args.automationProvenance ? { automationProvenance: args.automationProvenance } : {}),
    ...(args.cliProvenance ? { cliProvenance: args.cliProvenance } : {}),
    ...(args.createdWithAgent ? { createdWithAgent: args.createdWithAgent } : {}),
    ...(args.linkedIssue !== undefined ? { linkedIssue: args.linkedIssue } : {}),
    ...(args.linkedPR !== undefined ? { linkedPR: args.linkedPR } : {}),
    ...(args.linkedLinearIssue !== undefined ? { linkedLinearIssue: args.linkedLinearIssue } : {}),
    ...(args.linkedLinearIssueWorkspaceId !== undefined
      ? { linkedLinearIssueWorkspaceId: args.linkedLinearIssueWorkspaceId }
      : {}),
    ...(args.linkedLinearIssueOrganizationUrlKey !== undefined
      ? { linkedLinearIssueOrganizationUrlKey: args.linkedLinearIssueOrganizationUrlKey }
      : {}),
    ...(args.manualOrder !== undefined ? { manualOrder: args.manualOrder } : {}),
    ...(args.workspaceStatus !== undefined ? { workspaceStatus: args.workspaceStatus } : {}),
    ...(args.linkedGitLabIssue !== undefined ? { linkedGitLabIssue: args.linkedGitLabIssue } : {}),
    ...(args.linkedGitLabMR !== undefined ? { linkedGitLabMR: args.linkedGitLabMR } : {}),
    ...(args.linkedWorkItem !== undefined ? { linkedWorkItem: args.linkedWorkItem } : {}),
    ...(args.linkedItems !== undefined ? { linkedItems: args.linkedItems } : {}),
    ...workspaceCreateTagFields(store, args.tags),
    ...(args.linkedTaskSourceContext !== undefined
      ? { linkedTaskSourceContext: args.linkedTaskSourceContext }
      : {})
  })
  const portBlock = ensureWorktreePortBlock(store, target)
  const meta = portBlock ? { ...persistedMeta, portBlock } : persistedMeta
  const setup = await prepareFolderWorkspaceSetup({
    repo,
    workspace: {
      id: worktreeId,
      name: displayNameRequest.value || args.name,
      path: repo.path,
      portBlock
    },
    decision: args.setupDecision,
    approval: {
      contentHash: args.approvedSetupHash,
      trusted: store.getUI?.().trustedQuirkyHooks,
      uniqueRepoId: store.getRepos().filter((row) => row.id === repo.id).length === 1
    }
  })
  return {
    worktree: mergeFolderWorkspace(repo, worktreeId, meta),
    ...setup,
    ...(portBlock === null && isPortRangeExhausted(store)
      ? { portBlockWarning: PORT_RANGE_EXHAUSTED_WARNING }
      : {})
  }
}
