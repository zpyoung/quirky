import { createHash } from 'node:crypto'
import {
  finishAutomationWorkspaceProvenanceRequest,
  releaseAutomationWorkspaceProvenanceRequest,
  resolveAutomationWorkspaceProvenance
} from '../../../automations/workspace-provenance'
import { getLocalWorktreeCatalogVersion } from '../../../local-worktree-scan-generation'
import { getExplicitWorktreeIdSelector } from '../../runtime-worktree-selection'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { buildCliWorkspaceProvenance } from '../../../../shared/cli-workspace-provenance'
import { displayNameUpdatePinsLabel } from '../../../../shared/worktree/display-name-provenance'
import { getWorkspaceStatusWarning } from '../../../../shared/workspace-status-warning'
import type { WorktreeArchiveWarningCode } from '../../../../shared/runtime-worktree-contracts'
import { createWorktreeWithStartupAgent } from '../../../agent-launch/startup-agent-worktree-create'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { registerOrchestratorCreatedWorktree } from './fork-workstreams/worktree-create-workstream-membership'
import { buildManagedWorktreeCreateArgs, worktreeCreateRepoSelector } from './worktree-create-args'
import { resolvePairedCallerHostId } from './paired-caller-host-id'
import { resolveRuntimeNavigationTarget } from '../../../../shared/runtime-navigation'
import { resolveRpcWorkspaceCreatorProvenance } from '../workspace-creator-context'
import {
  WorktreeCreate,
  WorktreePrefetchCreateBase
} from '../../../../shared/rpc-contract/worktree-create-params'
import {
  WorktreeActivate,
  WorktreeFirstWorkBranchName,
  WorktreeForceDeleteBranch,
  WorktreeRemove,
  WorktreeResolveMrBase,
  WorktreeResolvePrBase,
  WorktreeRunApprovedSetup,
  WorktreeSelector,
  WorktreeSet,
  WorktreeSortOrder,
  WorktreeTeardownMissingTerminalsParams
} from '../../../../shared/rpc-contract/worktree-params'
import { runApprovedCreatedWorktreeSetup } from '../../created-worktree-approved-setup'
import { WORKTREE_CATALOG_METHODS } from './worktree-catalog-methods'
import { WORKTREE_PROVISIONED_ROOT_METHOD } from './worktree-provisioned-root-method'
import { waitsForWorktreeRemoval } from '../worktree-removal-marker-projection'
import { mobileWorktreeRemovalConfirmation } from './mobile-worktree-removal-confirmation'
import { PublicRpcError } from '../public-rpc-error'

function worktreeCreateReplayTarget(
  params: { cliProvenanceRequest?: unknown },
  context: RpcContext
): string | undefined {
  if (!params.cliProvenanceRequest || !context.caller) {
    return undefined
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([context.caller, params]))
    .digest('hex')
  return `worktree.create:${digest}`
}

export const WORKTREE_METHODS = [
  ...WORKTREE_CATALOG_METHODS,
  defineMethod({
    name: 'worktree.teardownMissingTerminals',
    permission: 'workspace',
    params: WorktreeTeardownMissingTerminalsParams,
    handler: async (params, { runtime }) =>
      runtime.teardownMissingManagedWorktreeTerminals(
        params.repo,
        params.worktreeIds,
        params.connectionId
      )
  }),
  defineMethod({
    name: 'worktree.runApprovedSetup',
    permission: 'workspace',
    params: WorktreeRunApprovedSetup,
    handler: async (params, { runtime }) =>
      runApprovedCreatedWorktreeSetup(runtime, params.worktree, params.approvedSetupHash)
  }),
  defineMethod({
    name: 'worktree.lineageList',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) => ({
      lineage: await runtime.listWorktreeLineage(),
      workspaceLineage: await runtime.listWorkspaceLineage()
    })
  }),
  defineMethod({
    name: 'worktree.show',
    permission: 'workspace',
    params: WorktreeSelector,
    handler: async (params, { runtime }) => ({
      worktree: await runtime.showManagedWorktree(params.worktree)
    })
  }),
  defineMethod({
    name: 'worktree.firstWorkBranchName',
    permission: 'workspace',
    params: WorktreeFirstWorkBranchName,
    handler: async (params, { runtime }) =>
      runtime.firstWorkBranchName(params.worktree, params.branch, params.action)
  }),
  defineMethod({
    name: 'worktree.sleep',
    permission: 'workspace',
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.sleepManagedWorktree(params.worktree)
  }),
  defineMethod({
    name: 'worktree.activate',
    permission: 'workspace',
    params: WorktreeActivate,
    handler: async (params, { runtime, clientKind }) =>
      // Why: clientKind ('mobile'|'runtime') scopes the host-renderer slept-agent
      // wake to phones so web/desktop activation behavior is unchanged.
      runtime.activateManagedWorktree(params.worktree, {
        notifyClients: params.notifyClients !== false,
        clientKind,
        navigation: resolveRuntimeNavigationTarget({
          navigation: params.navigation,
          notifyClients: params.notifyClients,
          clientKind,
          defaultTarget: 'host'
        })
      })
  }),
  defineMethod({
    name: 'worktree.create',
    permission: 'workspace',
    params: WorktreeCreate,
    handler: async (params, context) =>
      // Why: a mobile create interrupted by a connection migration is retried with
      // the same clientMutationId; dedupe so the host returns the in-flight/created
      // worktree instead of spawning a duplicate.
      context.runtime.dedupeWorktreeCreate(
        (params.clientMutationId && worktreeCreateReplayTarget(params, context)) || params,
        params.clientMutationId,
        async () => {
          const { runtime } = context
          const repo = await runtime.showRepo(worktreeCreateRepoSelector(params))
          const automationProvenance = resolveAutomationWorkspaceProvenance({
            authority: runtime,
            repoSelector: params.repo,
            repo,
            request: params.automationProvenanceRequest
          })
          // Why: provenance tokens are reserved before creation so retries can recover,
          // but failed create attempts must release the reservation for a safe retry.
          try {
            const result = await createWorktreeWithStartupAgent(
              runtime,
              buildManagedWorktreeCreateArgs(
                params,
                {
                  automationProvenance,
                  cliProvenance: buildCliWorkspaceProvenance(params.cliProvenanceRequest, {
                    startupAgent: params.startupAgent ?? params.createdWithAgent,
                    createdAt: Date.now()
                  }),
                  creatorProvenance: resolveRpcWorkspaceCreatorProvenance(context)
                },
                { ...context, resolvedRepo: repo }
              )
            )
            finishAutomationWorkspaceProvenanceRequest(params.automationProvenanceRequest)
            const workstreamMembership = await registerOrchestratorCreatedWorktree({
              context,
              params,
              repo,
              worktree: result.worktree
            })
            // Why stamped here: the create's change notification has bumped the generation, so this
            // names the catalog that contains the new worktree.
            const stamped = {
              ...result,
              catalogVersion: getLocalWorktreeCatalogVersion(repo.id),
              ...(workstreamMembership ? { workstreamMembership } : {})
            }
            // Why: agent callers need a stable dispatch target without traversing
            // terminal-list layout duplicates after creating the worktree.
            return params.startupAgent && result.startupTerminal?.handle
              ? { ...stamped, agentTerminalHandle: result.startupTerminal.handle }
              : stamped
          } catch (error) {
            releaseAutomationWorkspaceProvenanceRequest(params.automationProvenanceRequest)
            throw error
          }
        }
      )
  }),
  defineMethod({
    name: 'worktree.createReplay',
    permission: 'workspace',
    params: WorktreeCreate,
    handler: async (params, context) => {
      const target = worktreeCreateReplayTarget(params, context)
      const prior =
        target && params.clientMutationId
          ? context.runtime.replayWorktreeCreate(target, params.clientMutationId)
          : undefined
      if (!prior) {
        throw new PublicRpcError(
          'conflict',
          'worktree_create_receipt_unavailable',
          [],
          {},
          'This host has no matching create receipt. Inspect the workspace list before creating anything again.'
        )
      }
      return prior
    }
  }),
  WORKTREE_PROVISIONED_ROOT_METHOD,
  defineMethod({
    name: 'worktree.prefetchCreateBase',
    permission: 'workspace',
    params: WorktreePrefetchCreateBase,
    handler: async (params, { runtime }) => {
      await runtime.prefetchManagedWorktreeCreateBase({
        repoSelector: params.repo,
        baseBranch: params.baseBranch
      })
      return null
    }
  }),
  defineMethod({
    name: 'worktree.set',
    permission: 'workspace',
    params: WorktreeSet,
    handler: async (params, { runtime, clientKind }) => {
      const archiveWarnings: WorktreeArchiveWarningCode[] = []
      const worktree = await runtime.updateManagedWorktreeMeta(params.worktree, {
        displayName: params.displayName,
        ...(params.firstAgentMessageRenameError === null
          ? { firstAgentMessageRenameError: null }
          : {}),
        ...(params.displayName !== undefined
          ? { displayNameIsPinned: displayNameUpdatePinsLabel(params.displayName) }
          : {}),
        linkedIssue: params.linkedIssue,
        linkedPR: params.linkedPR,
        suppressedGitHubPR: params.suppressedGitHubPR,
        linkedLinearIssue: params.linkedLinearIssue,
        linkedLinearIssueWorkspaceId: params.linkedLinearIssueWorkspaceId,
        linkedLinearIssueOrganizationUrlKey: params.linkedLinearIssueOrganizationUrlKey,
        linkedGitLabMR: params.linkedGitLabMR,
        linkedGitLabIssue: params.linkedGitLabIssue,
        linkedWorkItem: params.linkedWorkItem,
        linkedItems: params.linkedItems,
        ...(params.linkedItemsBase !== undefined
          ? { linkedItemsBase: params.linkedItemsBase }
          : {}),
        ...(params.linkedItemsSelectionChanged !== undefined
          ? { linkedItemsSelectionChanged: params.linkedItemsSelectionChanged }
          : {}),
        linkedTaskSourceContext: params.linkedTaskSourceContext,
        comment: params.comment,
        isArchived: params.isArchived,
        isUnread: params.isUnread,
        unreadSource: params.unreadSource,
        addTags: params.addTags,
        removeTags: params.removeTags,
        isPinned: params.isPinned,
        sortOrder: params.sortOrder,
        manualOrder: params.manualOrder,
        lastActivityAt: params.lastActivityAt,
        createdAt: params.createdAt,
        sparseDirectories: params.sparseDirectories,
        sparseBaseRef: params.sparseBaseRef,
        sparsePresetId: params.sparsePresetId,
        baseRef: params.baseRef,
        workspaceStatus: params.workspaceStatus,
        pushTarget: params.pushTarget,
        diffComments: params.diffComments,
        diffCommentChanges: params.diffCommentChanges,
        mobileDiffReview: params.mobileDiffReview,
        // Why: only the desktop app writes group membership. `worktree.set` is on
        // the mobile allowlist as a whole and mobile has no group concept, so the
        // key is omitted (not set to undefined, which would clobber on merge)
        // rather than gating the whole method. 'runtime' still carries it, which is
        // the path a desktop write to an SSH-hosted worktree takes.
        ...(clientKind === 'mobile' ? {} : { projectGroupId: params.projectGroupId }),
        lineage:
          params.parentWorktree || params.noParent === true
            ? {
                parentWorktree: params.parentWorktree,
                noParent: params.noParent === true
              }
            : undefined,
        onWarning: (code) => archiveWarnings.push(code)
      })
      const statusWarning = getWorkspaceStatusWarning(
        params.workspaceStatus,
        () => runtime.getUIState().workspaceStatuses
      )
      const warnings = [...(statusWarning ? [statusWarning] : []), ...archiveWarnings]
      return {
        worktree,
        ...(params.diffCommentChanges ? { diffCommentChangesApplied: true } : {}),
        ...(params.diffCommentChanges?.removeDelivered ? { diffCommentDeliveryApplied: true } : {}),
        ...(warnings.length > 0 ? { warnings } : {})
      }
    }
  }),
  defineMethod({
    name: 'worktree.persistSortOrder',
    permission: 'workspace',
    params: WorktreeSortOrder,
    handler: async (params, { runtime }) =>
      runtime.persistManagedWorktreeSortOrder(params.orderedIds, params.hostIds)
  }),
  defineMethod({
    name: 'worktree.resolvePrBase',
    permission: 'workspace',
    params: WorktreeResolvePrBase,
    handler: async (params, { runtime }) =>
      runtime.resolveManagedPrBase({
        repoSelector: params.repo,
        prNumber: params.prNumber,
        headRefName: params.headRefName,
        baseRefName: params.baseRefName,
        isCrossRepository: params.isCrossRepository
      })
  }),
  defineMethod({
    name: 'worktree.resolveMrBase',
    permission: 'workspace',
    params: WorktreeResolveMrBase,
    handler: async (params, { runtime }) =>
      runtime.resolveManagedMrBase({
        repoSelector: params.repo,
        mrIid: params.mrIid,
        sourceBranch: params.sourceBranch,
        targetBranch: params.targetBranch,
        isCrossRepository: params.isCrossRepository
      })
  }),
  defineMethod({
    name: 'worktree.rm',
    permission: 'workspace',
    params: WorktreeRemove,
    handler: async (params, context) => {
      const { runtime } = context
      if (
        context.clientKind === 'mobile' &&
        (params.allowUnverifiedPtyStop ||
          params.allowFailedArchiveHook ||
          (params.runHooks &&
            params.approvedArchiveHash === undefined &&
            params.approvedFolderArchiveHash === undefined))
      ) {
        throw new InvalidArgumentError(
          'Review the archive command or use the desktop to override removal checks.'
        )
      }
      // Translate a paired client's runtime-local host spelling before host-qualified reads.
      let resolvedHostId = resolvePairedCallerHostId(
        () => runtime.listRepos(),
        params.worktree,
        params.hostId
      )
      // Older mobile clients omit hostId, so resolve through the ambiguity gate
      // before pinning removal. An ambiguous selector still fails closed: two
      // hosts own the id and an unqualified client cannot say which it meant.
      if (!resolvedHostId) {
        try {
          resolvedHostId = (await runtime.showManagedWorktree(params.worktree)).hostId
          if (!resolvedHostId) {
            throw new Error('worktree.rm could not resolve the workspace host')
          }
        } catch (error) {
          // 'selector_not_found' is not a failure to attribute — Git simply no
          // longer lists the path. A delete legitimately arrives in that state and
          // `removeManagedWorktree` handles it, so a stale workspace stays
          // deletable by a client that sends no host. Anything else propagates.
          if (!(error instanceof Error) || error.message !== 'selector_not_found') {
            throw error
          }
        }
      }
      // Why parsed, not resolved: an `id:` selector (what clients send) names its repo, and a second
      // resolution costs a scan and throws for an id two hosts share. Other selectors stay unstamped.
      const explicitWorktreeId = getExplicitWorktreeIdSelector(params.worktree)
      const repoId = explicitWorktreeId ? splitWorktreeId(explicitWorktreeId)?.repoId : undefined
      const mobileConfirmation =
        context.clientKind === 'mobile'
          ? mobileWorktreeRemovalConfirmation(context, params, resolvedHostId)
          : undefined
      const result = await runtime
        .removeManagedWorktree(params.worktree, {
          force: !mobileConfirmation && params.force === true,
          ...(mobileConfirmation ? { mobileRemovalReview: mobileConfirmation.review } : {}),
          runHooks: params.runHooks === true,
          approvedArchiveHash: params.approvedArchiveHash,
          ...(context.clientKind === 'mobile' && params.runHooks
            ? { requireArchiveApproval: true }
            : {}),
          approvedFolderArchiveHash: params.approvedFolderArchiveHash,
          allowUnverifiedPtyStop: params.allowUnverifiedPtyStop === true,
          allowFailedArchiveHook: params.allowFailedArchiveHook === true,
          ...(resolvedHostId ? { hostId: resolvedHostId } : {}),
          waitForBackgroundRemoval: waitsForWorktreeRemoval(context, params)
        })
        .catch((error: unknown) => {
          if (mobileConfirmation) {
            mobileConfirmation.refuse(error)
          }
          throw error
        })
      return {
        removed: result.removing !== true,
        ...result,
        ...(repoId ? { catalogVersion: getLocalWorktreeCatalogVersion(repoId) } : {})
      }
    }
  }),
  defineMethod({
    name: 'worktree.forceDeleteBranch',
    permission: 'workspace',
    params: WorktreeForceDeleteBranch,
    handler: async (params, { runtime }) => {
      const hostId = resolvePairedCallerHostId(
        () => runtime.listRepos(),
        params.worktree,
        params.hostId
      )
      return hostId
        ? runtime.forceDeletePreservedBranch(
            params.worktree,
            params.branchName,
            params.expectedHead,
            hostId
          )
        : runtime.forceDeletePreservedBranch(
            params.worktree,
            params.branchName,
            params.expectedHead
          )
    }
  })
]
