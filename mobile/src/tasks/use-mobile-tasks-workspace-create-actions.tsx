import { hostNewWorktreeSessionRoute } from '../host-route-action-state'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import { taskRepoClient, taskRepoServer } from './task-repo-host-routing'
import { settingsRead } from '../transport/settings-read-operations'
import type { WorkspaceSshStateModel } from './use-mobile-tasks-workspace-ssh-state'
import {
  WORKTREE_CREATE_TIMEOUT_MS,
  type WorkspaceAgentChoice,
  buildTaskWorkspaceCreateParams,
  isSetupHookTrusted,
  isWorkspaceAgentEnabled,
  pickWorkspaceAgent,
  piBoltProviderEnabled,
  shouldResolveHostedReviewStartPoint,
  useCallback,
  wasSetupHookPreviouslyApproved
} from './mobile-tasks-dependencies'
import type {
  ActionableTaskItem,
  GitPushTarget,
  RuntimeTaskSettings,
  SetupDecision
} from './mobile-tasks-legacy-foundation'
import {
  worktreeCreateRun,
  worktreeMrBaseResolve,
  worktreePrBaseResolve
} from './mobile-workspace-create-operations'
import { createWorktreeWithNameRetry } from './worktree-create-retry'
import { readNewWorktreeRuntimeCapabilities } from './worktree-create-capability'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'

export function useMobileTasksWorkspaceCreateActions(model: WorkspaceSshStateModel) {
  const {
    client,
    ensureWorkspaceSshReady,
    getWorkspaceTargetRepo,
    hostId,
    resolveCreateSetupDecision,
    router,
    runtimeTaskSettings,
    setActionItem,
    setCreatingKey,
    setError,
    setQuirkyYamlTrustPrompt,
    setRuntimeTaskSettings,
    setSetupPrompt,
    setWorkspaceAgent,
    setWorkspaceAgentOverridden,
    setWorkspaceCreateDraft,
    taskStateHydrated,
    tasksSupported,
    trustedQuirkyHooks,
    workspaceDetectedAgentIds,
    workspaceLastAutoName,
    workspacePiBolt
  } = model
  const createWorkspace = useCallback(
    async (
      item: ActionableTaskItem,
      repoIdOverride?: string,
      setupOverride?: Exclude<SetupDecision, 'inherit'>,
      agentOverride?: WorkspaceAgentChoice,
      workspaceNameOverride?: string,
      noteOverride?: string,
      baseBranchOverride?: string,
      branchNameOverride?: string,
      sparseCheckoutOverride?: { directories: string[]; presetId?: string },
      approvedSetupContentHash?: string
    ): Promise<void> => {
      if (!client || !tasksSupported || !taskStateHydrated) {
        return
      }
      setCreatingKey(item.key)
      setError('')
      try {
        const targetRepo = getWorkspaceTargetRepo(item, repoIdOverride)
        if (!targetRepo) {
          throw new Error(
            item.provider === 'linear'
              ? 'Add a Git repository before creating a Linear workspace.'
              : 'Repository not found.'
          )
        }
        await ensureWorkspaceSshReady(targetRepo)
        let latestRuntimeTaskSettings = runtimeTaskSettings
        try {
          const settingsReply = await settingsRead.request(client)
          const settingsResult = settingsRead.interpret(settingsReply)
          if (settingsResult.accepted) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
            latestRuntimeTaskSettings = (settingsResult.value ?? {}) as RuntimeTaskSettings
            setRuntimeTaskSettings(latestRuntimeTaskSettings)
          }
        } catch {
          // Best-effort refresh; the runtime still validates agent availability before spawning.
        }
        const piBoltAvailable = !!workspacePiBolt && !targetRepo.connectionId
        const selectedAgent =
          agentOverride &&
          (agentOverride === 'blank' ||
            agentOverride === 'pi-bolt' ||
            isWorkspaceAgentEnabled(agentOverride, latestRuntimeTaskSettings.disabledTuiAgents))
            ? agentOverride
            : pickWorkspaceAgent(latestRuntimeTaskSettings, workspaceDetectedAgentIds, {
                piBoltAvailable
              })
        if (
          agentOverride === 'pi-bolt' &&
          (!piBoltAvailable || !piBoltProviderEnabled(latestRuntimeTaskSettings))
        ) {
          setWorkspaceAgent(selectedAgent === 'pi-bolt' ? null : selectedAgent)
          setWorkspaceAgentOverridden(false)
          throw new Error(
            'Pi-Bolt is unavailable or switched off for chat. Choose another agent before creating.'
          )
        }
        if (
          agentOverride &&
          agentOverride !== 'blank' &&
          agentOverride !== 'pi-bolt' &&
          !isWorkspaceAgentEnabled(agentOverride, latestRuntimeTaskSettings.disabledTuiAgents)
        ) {
          setWorkspaceAgent(selectedAgent)
          setWorkspaceAgentOverridden(false)
          throw new Error('Selected agent is disabled. Choose an enabled agent before creating.')
        }
        const setupResolution = await resolveCreateSetupDecision(targetRepo, setupOverride)
        const comment = noteOverride?.trim()
        if (setupResolution.kind === 'prompt') {
          // Why: desktop does not silently create when a repo policy says setup
          // requires a per-workspace decision. Mobile must ask before create too.
          setSetupPrompt({
            item,
            ...(repoIdOverride ? { repoIdOverride } : {}),
            ...(agentOverride ? { agentOverride } : {}),
            ...(workspaceNameOverride ? { workspaceNameOverride } : {}),
            ...(comment ? { noteOverride: comment } : {}),
            ...(baseBranchOverride ? { baseBranchOverride } : {}),
            ...(branchNameOverride ? { branchNameOverride } : {}),
            ...(sparseCheckoutOverride ? { sparseCheckoutOverride } : {}),
            repoName: targetRepo.displayName,
            command: setupResolution.command,
            source: setupResolution.source
          })
          return
        }
        const setupDecision = setupResolution.decision
        if (
          setupDecision === 'run' &&
          setupResolution.setupTrust &&
          setupResolution.setupTrust.contentHash !== approvedSetupContentHash &&
          !isSetupHookTrusted(
            trustedQuirkyHooks,
            targetRepo.id,
            setupResolution.setupTrust.contentHash
          )
        ) {
          // Why: desktop prompts before running repo-owned quirky.yaml hooks. Mobile
          // stores the same trust hash in persisted UI state so either surface can
          // approve the script version for future workspace creates.
          setSetupPrompt(null)
          setQuirkyYamlTrustPrompt({
            item,
            ...(repoIdOverride ? { repoIdOverride } : {}),
            setupOverride: 'run',
            ...(agentOverride ? { agentOverride } : {}),
            ...(workspaceNameOverride ? { workspaceNameOverride } : {}),
            ...(comment ? { noteOverride: comment } : {}),
            ...(baseBranchOverride ? { baseBranchOverride } : {}),
            ...(branchNameOverride ? { branchNameOverride } : {}),
            ...(sparseCheckoutOverride ? { sparseCheckoutOverride } : {}),
            repoId: targetRepo.id,
            repoName: targetRepo.displayName,
            scriptContent: setupResolution.setupTrust.scriptContent,
            contentHash: setupResolution.setupTrust.contentHash,
            previouslyApproved: wasSetupHookPreviouslyApproved(trustedQuirkyHooks, targetRepo.id)
          })
          return
        }
        const trimmedWorkspaceName = workspaceNameOverride?.trim() ?? ''
        const nameIsAutoManaged =
          !trimmedWorkspaceName || trimmedWorkspaceName === workspaceLastAutoName
        let hostedStartPoint: { baseBranch: string; pushTarget?: GitPushTarget } | undefined
        if (item.provider === 'github') {
          const source = item.source
          if (
            shouldResolveHostedReviewStartPoint({
              type: source.type,
              baseBranchOverride
            })
          ) {
            const reply = await worktreePrBaseResolve.request(
              client,
              {
                repo: `id:${source.repoId}`,
                prNumber: source.number,
                ...(source.branchName ? { headRefName: source.branchName } : {}),
                ...(source.isCrossRepository !== undefined
                  ? { isCrossRepository: source.isCrossRepository }
                  : {})
              },
              { timeoutMs: 30_000 }
            )
            const result = worktreePrBaseResolve.interpret(reply)
            if ('error' in result) {
              throw new Error(result.error)
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolved arm requires `baseBranch` and passes the rest of the start point through, because the create params spread the record and the host reads what it recognises.
            hostedStartPoint = result as { baseBranch: string; pushTarget?: GitPushTarget }
          }
        } else if (item.provider === 'gitlab') {
          const source = item.source
          if (
            shouldResolveHostedReviewStartPoint({
              type: source.type,
              baseBranchOverride
            })
          ) {
            const reply = await worktreeMrBaseResolve.request(
              client,
              {
                repo: `id:${source.repoId}`,
                mrIid: source.number,
                ...(source.branchName ? { sourceBranch: source.branchName } : {}),
                ...(source.isCrossRepository !== undefined
                  ? { isCrossRepository: source.isCrossRepository }
                  : {})
              },
              { timeoutMs: 30_000 }
            )
            const result = worktreeMrBaseResolve.interpret(reply)
            if ('error' in result) {
              throw new Error(result.error)
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as the PR arm above.
            hostedStartPoint = result as { baseBranch: string; pushTarget?: GitPushTarget }
          }
        }
        const params = buildTaskWorkspaceCreateParams({
          item,
          targetRepoId: targetRepo.id,
          setupDecision,
          agent: selectedAgent,
          workspaceName: workspaceNameOverride,
          note: comment,
          baseBranch: baseBranchOverride,
          branchNameOverride,
          sparseCheckout: sparseCheckoutOverride,
          hostedStartPoint,
          nameIsAutoManaged
        })
        let destination
        if (selectedAgent === 'pi-bolt') {
          const owner = taskRepoClient(client, targetRepo)
          const support = await readNewWorktreeRuntimeCapabilities(owner)
          const created = await createWorktreeWithNameRetry({
            client: owner,
            baseName: String(params.name),
            worktreeCreateIdempotency: support.worktreeCreateIdempotency,
            agentLaunch: {
              agent: PI_BOLT_AGENT_ID,
              surface: 'chat',
              prompt: { text: item.source.url, delivery: 'draft' },
              supported: support.agentLaunch
            },
            buildParams: (name) => ({ ...params, name })
          })
          if ('error' in created) {
            throw new Error(created.error)
          }
          destination = hostNewWorktreeSessionRoute(
            hostId,
            created.worktreeId,
            created.name,
            created.warning
          )
        } else {
          const reply = await worktreeCreateRun.request(client, params, {
            timeoutMs: WORKTREE_CREATE_TIMEOUT_MS
          })
          const { worktree, warning } = worktreeCreateRun.interpret(reply)
          destination = hostNewWorktreeSessionRoute(
            hostId,
            worktree.id,
            worktree.displayName ?? item.title,
            warning
          )
        }
        setActionItem(null)
        setWorkspaceCreateDraft(null)
        setSetupPrompt(null)
        router.push(workspaceRouteHref(destination, taskRepoServer(targetRepo)))
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to create workspace')
      } finally {
        setCreatingKey(null)
      }
    },
    [
      client,
      ensureWorkspaceSshReady,
      getWorkspaceTargetRepo,
      hostId,
      resolveCreateSetupDecision,
      router,
      runtimeTaskSettings,
      taskStateHydrated,
      tasksSupported,
      trustedQuirkyHooks,
      workspaceDetectedAgentIds,
      workspaceLastAutoName,
      workspacePiBolt
    ]
  )
  return Object.assign(model, { createWorkspace })
}

export type WorkspaceCreateActionsModel = ReturnType<typeof useMobileTasksWorkspaceCreateActions>
