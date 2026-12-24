import { AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-launch-picker-defaults'
import { createWorktreeOnRuntimeHost } from './host-planned-agent-launch'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/runtime-client-target'
import { repoHostId } from '../listing/worktree-host-ownership'
import {
  isUnresolvedOwnerHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host'
import { adoptFromEndpoint } from '../../../adopt-from-endpoint'
import type { WorktreeSlice } from '../../worktree-helpers'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import {
  pickClientWorktreeCreateSettings,
  type ClientWorktreeCreateSettings
} from './client-worktree-create-settings'
import {
  CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS,
  getClientWorktreeCreateCandidate,
  getGeneratedWorktreeCreateRetryCandidate,
  isRetryableWorktreeCreateConflict
} from '../../../../../../shared/new-workspace/worktree-create-retry-policy'
import {
  assertRuntimeEnvironmentCapability,
  runtimeEnvironmentSupportsCapability
} from '../../../../runtime/runtime-rpc-client'
import { assertTargetAssignsCreateTags } from '../../../../runtime/runtime-create-tags-capability'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import { runtimeTargetForRepoOwner } from '@/lib/repo-runtime-owner'
import { WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY } from '../../../../../../shared/protocol-version'
import { WORKTREE_BRANCH_INTENT_RUNTIME_CAPABILITY } from '../../../../../../shared/protocol-version'
import { showLocalBaseRefUpdateSuggestionToast } from '@/components/sidebar/local-base-ref-suggestion-toast'
import { requestWorktreeBaseFallbackNotice } from '@/components/worktree-base-fallback-notice'
import { showLocalBaseRefRefreshToast } from './local-base-ref-refresh-toast'
import { reviewSetupTrustMismatch } from './created-worktree-setup-trust'
import { applyCreatedWorktree } from './created-worktree-state-merge'
import { adoptRuntimeProvisionedRoot } from './runtime-provisioned-root-adoption'
import { isRuntimeLineageParentMissingError } from '../listing/runtime-worktree-rpc-errors'
import {
  buildLocalWorktreeCreateArgs,
  type CreatedWorktreeResult,
  type WorktreeCreateAttempt,
  type WorktreeCreateRequest
} from './worktree-create-payload'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { holdCreatedSidebarWorkspace } from '@/lib/sidebar-pending-layer'
import {
  notifyWorktreeParentDropped,
  resolveWorktreeCreateParent,
  type WorktreeCreateParentPick
} from './worktree-create-parent-pick'

type RuntimeTarget = RuntimeClientTarget

type CreateAttemptOutcome = {
  result: CreatedWorktreeResult
  /** The host had no such parent, so this attempt was retried unattached. */
  droppedParent: boolean
}

async function runCreateAttempt(
  request: WorktreeCreateRequest,
  attempt: WorktreeCreateAttempt,
  target: RuntimeTarget,
  clientCreateSettings: ClientWorktreeCreateSettings = {}
): Promise<CreateAttemptOutcome> {
  const provisionedRoot = request.options?.provisionedRoot
  const create = async (
    parentWorkspace: WorktreeCreateAttempt['parentWorkspace']
  ): Promise<CreatedWorktreeResult> =>
    provisionedRoot
      ? target.kind === 'environment'
        ? await adoptRuntimeProvisionedRoot(
            target,
            request,
            { ...attempt, parentWorkspace },
            provisionedRoot
          )
        : await window.api.worktrees.adoptProvisionedRoot({
            ...buildLocalWorktreeCreateArgs(request, { ...attempt, parentWorkspace }),
            ...provisionedRoot
          })
      : target.kind === 'local'
        ? // Why local can still reject on the parent: paired web clients route this API to their host.
          await window.api.worktrees.create(
            buildLocalWorktreeCreateArgs(request, { ...attempt, parentWorkspace })
          )
        : await createWorktreeOnRuntimeHost(
            target.environmentId,
            request,
            { ...attempt, parentWorkspace },
            clientCreateSettings
          )
  try {
    return { result: await create(attempt.parentWorkspace), droppedParent: false }
  } catch (error) {
    if (!attempt.parentWorkspace || !isRuntimeLineageParentMissingError(error)) {
      throw error
    }
    return { result: await create(undefined), droppedParent: true }
  }
}

/** True when the create landed without the nesting the caller asked for. */
function lostRequestedParent(
  outcome: CreateAttemptOutcome,
  parent: WorktreeCreateParentPick,
  target: RuntimeTarget
): boolean {
  if (outcome.droppedParent) {
    return true
  }
  if (parent.pickedParentWorktreeId) {
    return !outcome.result.lineage
  }
  // Why local-only: older hosts predate the top-level workspace lineage field, so its absence
  // over RPC would warn about a nesting that actually landed.
  return (
    target.kind === 'local' && Boolean(parent.parentWorkspace) && !outcome.result.workspaceLineage
  )
}

export function createCreateWorktree(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['createWorktree'] {
  return async (
    repoId,
    name,
    baseBranch,
    setupDecision = 'inherit',
    sparseCheckout,
    displayName,
    linkedIssue,
    linkedPR,
    pushTarget,
    createdWithAgent,
    linkedLinearIssue,
    branchNameOverride,
    workspaceStatus,
    linkedGitLabMR,
    linkedGitLabIssue,
    startup,
    pendingFirstAgentMessageRename,
    creationId,
    linkedLinearIssueWorkspaceId,
    linkedLinearIssueOrganizationUrlKey,
    compareBaseRef,
    options
  ) => {
    const request: WorktreeCreateRequest = {
      repoId,
      name,
      baseBranch,
      setupDecision,
      sparseCheckout,
      displayName,
      linkedIssue,
      linkedPR,
      pushTarget,
      createdWithAgent,
      linkedLinearIssue,
      branchNameOverride,
      workspaceStatus,
      linkedGitLabMR,
      linkedGitLabIssue,
      startup,
      pendingFirstAgentMessageRename,
      creationId,
      linkedLinearIssueWorkspaceId,
      linkedLinearIssueOrganizationUrlKey,
      compareBaseRef,
      options
    }
    try {
      // Why: manual sort is user-authored order; stamp new workspaces at the top rather than relying on sortOrder fallback.
      const manualOrder = get().sortBy === 'manual' ? Date.now() : undefined
      if (isUnresolvedOwnerHostId(options?.executionHostId)) {
        // Why: the direct-SSH fallback below would otherwise create it on this machine.
        throw new Error('The workspace host is unresolved. Choose a host and retry.')
      }
      // Direct SSH still uses desktop IPC; paired runtimes use their captured environment.
      const target = options?.executionHostId
        ? (runtimeRpcTargetForAuthorityKey(options.executionHostId) ?? { kind: 'local' as const })
        : runtimeTargetForRepoOwner(get(), repoId)
      if (!target) {
        throw new Error('The project host is unresolved. Choose a host and retry.')
      }
      const creationHostId = adoptFromEndpoint(target, {
        kind: 'createdWorktree',
        requestedHostId: options?.executionHostId,
        resolveOwnHostId: () => repoHostId(get(), repoId)
      })
      // Why outside the retry loop: a branch-name conflict retry must not re-warn about the same dropped pick.
      const parent = resolveWorktreeCreateParent(get(), options?.parentWorktreeId, creationHostId)
      let warnedParentDropped = false
      const warnParentDroppedOnce = (): void => {
        if (warnedParentDropped) {
          return
        }
        warnedParentDropped = true
        notifyWorktreeParentDropped(get(), parent)
      }
      if (parent.staleBeforeCreate) {
        warnParentDroppedOnce()
      }
      if (
        target.kind === 'environment' &&
        options?.startupDraft &&
        options.startupLaunchOverrides
      ) {
        await assertRuntimeEnvironmentCapability(
          target.environmentId,
          AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY,
          'Update the remote runtime to use the selected launch options'
        )
      }
      if (
        target.kind === 'environment' &&
        (options?.linkedWorkItem?.provider === 'jira' ||
          options?.linkedTaskSourceContext?.provider === 'jira')
      ) {
        await assertRuntimeEnvironmentCapability(
          target.environmentId,
          WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
          'Update the remote runtime to link Jira'
        )
      }
      if (options?.tags?.length) {
        await assertTargetAssignsCreateTags(target)
      }
      if (
        options?.provisionedRoot &&
        target.kind === 'environment' &&
        options.provisionedRoot.executionHostId !== toRuntimeExecutionHostId(target.environmentId)
      ) {
        throw new Error("The provisioned root's host does not match the workspace host.")
      }
      const supportsBranchIntent =
        target.kind === 'local' ||
        !options?.branchIntent ||
        (await runtimeEnvironmentSupportsCapability(
          target.environmentId,
          WORKTREE_BRANCH_INTENT_RUNTIME_CAPABILITY
        ))
      const createRequest =
        supportsBranchIntent || !options
          ? request
          : { ...request, options: { ...options, branchIntent: undefined } }
      for (let attempt = 0; attempt < CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS; attempt += 1) {
        try {
          const outcome = await runCreateAttempt(
            createRequest,
            {
              name: options?.nameWasGenerated
                ? getGeneratedWorktreeCreateRetryCandidate(name, attempt)
                : getClientWorktreeCreateCandidate(name, attempt),
              // Why: older runtimes reject exact PR branch overrides on collision, so retry both branch and worktree names.
              branchNameOverride: branchNameOverride
                ? supportsBranchIntent && options?.branchIntent === 'reuse'
                  ? branchNameOverride
                  : getClientWorktreeCreateCandidate(branchNameOverride, attempt)
                : undefined,
              parentWorkspace: parent.parentWorkspace,
              manualOrder
            },
            target,
            pickClientWorktreeCreateSettings(get().settings)
          )
          if (lostRequestedParent(outcome, parent, target)) {
            warnParentDroppedOnce()
          }
          applyCreatedWorktree(set, repoId, outcome.result, creationHostId)
          const created = get().getKnownWorktreeById(outcome.result.worktree.id, creationHostId)
          if (created) {
            holdCreatedSidebarWorkspace({ worktree: created })
          }
          const { result } = outcome
          if (!options?.automationProvenanceRequest) {
            reviewSetupTrustMismatch(get, repoId, creationHostId, result, target)
          }
          if (result.warning) {
            toast.warning(result.warning)
          } else if (options?.automationProvenanceRequest && result.setupTrustMismatch) {
            toast.warning(
              translate(
                'automations.setupTrust.changed',
                'Setup was skipped because its commands changed. Edit the automation to review them again.'
              )
            )
          }
          showLocalBaseRefRefreshToast(result.localBaseRefRefresh, result.worktree, {
            target,
            disableCheck: () => get().updateSettings({ refreshLocalBaseRefOnWorktreeCreate: false })
          })
          if (result.portBlockWarning) {
            toast.warning(
              translate(
                'auto.store.slices.worktrees.portRangeFull',
                'Created without a port block'
              ),
              {
                description: translate(
                  'auto.store.slices.worktrees.portRangeFullDetail',
                  'The port range on this host is full, so this workspace has no ports reserved.'
                )
              }
            )
          }
          if (result.baseFallback) {
            requestWorktreeBaseFallbackNotice(result.baseFallback)
          }
          showLocalBaseRefUpdateSuggestionToast(result.localBaseRefUpdateSuggestion, {
            updateSettings: get().updateSettings,
            getSettings: () => get().settings,
            openSettingsPage: get().openSettingsPage,
            openSettingsTarget: get().openSettingsTarget
          })
          return result
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const shouldRetry = isRetryableWorktreeCreateConflict(message)
          if (!shouldRetry || attempt === CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS - 1) {
            throw error
          }
        }
      }

      throw new Error('Failed to create worktree after retrying branch conflicts.')
    } catch (err) {
      console.error('Failed to create worktree:', err)
      throw err
    }
  }
}
