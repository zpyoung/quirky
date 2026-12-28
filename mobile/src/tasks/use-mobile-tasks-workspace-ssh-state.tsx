import type { WorkspaceSparseActionsModel } from './use-mobile-tasks-workspace-sparse-actions'
import { taskRepoClient } from './task-repo-host-routing'
import {
  normalizeSetupHookTrust,
  pickWorkspaceAgent,
  resolveWorkspaceAgentSelection,
  useCallback,
  useEffect,
  useMemo
} from './mobile-tasks-dependencies'
import type {
  RepoHooksResponse,
  RepoSummary,
  SetupDecision
} from './mobile-tasks-legacy-foundation'
import {
  localAgentDetectionRead,
  remoteAgentDetectionRead,
  repoSetupHooksRead,
  sshRepoConnectRun,
  sshRepoStateRead
} from './mobile-workspace-source-operations'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import { registeredAgentsRead } from '../session/mobile-registered-agents-operations'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../src/shared/protocol-version'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'

export function useMobileTasksWorkspaceSshState(model: WorkspaceSparseActionsModel) {
  const {
    client,
    runtimeTaskSettings,
    setWorkspaceAgent,
    setWorkspaceAgentOverridden,
    setWorkspaceDetectedAgentIds,
    setWorkspaceSshConnecting,
    setWorkspaceSshState,
    tasksSupported,
    workspaceAgent,
    workspaceAgentOverridden,
    workspaceCreateDraft,
    workspaceCreateRequiresSshConnection,
    workspaceCreateSshStatus,
    workspaceCreateTargetConnectionId,
    workspaceCreateTargetRepo,
    workspaceDetectedAgentIds,
    workspaceSshState,
    workspacePiBolt,
    setWorkspacePiBolt
  } = model
  const hostCapabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const connectWorkspaceSshRepo = useCallback(async (): Promise<void> => {
    if (!client || !tasksSupported || !workspaceCreateTargetConnectionId) {
      return
    }
    setWorkspaceSshConnecting(true)
    setWorkspaceSshState({
      targetId: workspaceCreateTargetConnectionId,
      status: 'connecting',
      error: null,
      reconnectAttempt: 0
    })
    try {
      const reply = await sshRepoConnectRun.request(
        client,
        { targetId: workspaceCreateTargetConnectionId },
        { timeoutMs: 120_000 }
      )
      const state = sshRepoConnectRun.interpret(reply)
      setWorkspaceSshState(
        state ?? {
          targetId: workspaceCreateTargetConnectionId,
          status: 'connected',
          error: null,
          reconnectAttempt: 0
        }
      )
    } catch (err) {
      setWorkspaceSshState({
        targetId: workspaceCreateTargetConnectionId,
        status: 'error',
        error: err instanceof Error ? err.message : 'Failed to connect to SSH repository.',
        reconnectAttempt: 0
      })
    } finally {
      setWorkspaceSshConnecting(false)
    }
  }, [client, tasksSupported, workspaceCreateTargetConnectionId])

  const ensureWorkspaceSshReady = useCallback(
    async (repo: RepoSummary): Promise<void> => {
      if (!repo.connectionId || !client || !tasksSupported) {
        return
      }
      if (
        workspaceSshState?.targetId === repo.connectionId &&
        workspaceSshState.status === 'connected'
      ) {
        return
      }
      const reply = await sshRepoStateRead.request(client, { targetId: repo.connectionId })
      const state = sshRepoStateRead.interpret(reply) ?? null
      if (state) {
        setWorkspaceSshState(state)
      }
      if (state?.status !== 'connected') {
        throw new Error(`Connect ${repo.displayName} before creating a workspace.`)
      }
    },
    [client, tasksSupported, workspaceSshState]
  )

  useEffect(() => {
    if (!tasksSupported || !workspaceCreateDraft || !client || !workspaceCreateTargetRepo) {
      setWorkspaceDetectedAgentIds(null)
      setWorkspacePiBolt(null)
      return
    }
    if (workspaceCreateTargetRepo.connectionId && workspaceCreateSshStatus !== 'connected') {
      // Why: remote agent detection runs on the SSH host through the relay; a
      // disconnected repo would fail and cache an empty agent list.
      setWorkspaceDetectedAgentIds(null)
      setWorkspacePiBolt(null)
      return
    }
    let stale = false
    setWorkspaceDetectedAgentIds(null)
    setWorkspacePiBolt(null)
    const repoClient = taskRepoClient(client, workspaceCreateTargetRepo)
    // Pi-Bolt comes from the host roster, never CLI detection, and chats do not run on SSH repos.
    if (
      !workspaceCreateTargetRepo.connectionId &&
      hostCapabilities?.includes(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY) ===
        true
    ) {
      void registeredAgentsRead
        .request(repoClient)
        .then((reply) => {
          if (stale) {
            return
          }
          const verdict = registeredAgentsRead.interpret(reply)
          const row = verdict.accepted
            ? verdict.value?.find((candidate) => candidate.agent === PI_BOLT_AGENT_ID)
            : undefined
          setWorkspacePiBolt(row ? { label: row.displayName ?? 'Pi-Bolt' } : null)
        })
        .catch(() => {
          if (!stale) {
            setWorkspacePiBolt(null)
          }
        })
    }
    const detection = workspaceCreateTargetRepo.connectionId
      ? {
          operation: remoteAgentDetectionRead,
          reply: remoteAgentDetectionRead.request(repoClient, {
            connectionId: workspaceCreateTargetRepo.connectionId
          })
        }
      : { operation: localAgentDetectionRead, reply: localAgentDetectionRead.request(repoClient) }
    void detection.reply
      .then((reply) => {
        if (stale) {
          return
        }
        const detected = detection.operation.interpret(reply)
        setWorkspaceDetectedAgentIds(detected.accepted ? new Set(detected.value) : new Set())
      })
      .catch(() => {
        if (!stale) {
          setWorkspaceDetectedAgentIds(new Set())
        }
      })
    return () => {
      stale = true
    }
  }, [
    client,
    hostCapabilities,
    tasksSupported,
    workspaceCreateDraft,
    workspaceCreateSshStatus,
    workspaceCreateTargetRepo
  ])
  const piBoltAvailable = workspacePiBolt !== null && !workspaceCreateTargetRepo?.connectionId

  const workspaceAgentSelection = resolveWorkspaceAgentSelection({
    selectionActive: tasksSupported && workspaceCreateDraft !== null,
    settings: runtimeTaskSettings,
    detectedAgentIds: workspaceDetectedAgentIds,
    agent: workspaceAgent,
    overridden: workspaceAgentOverridden,
    piBoltAvailable
  })
  if (
    workspaceAgentSelection.agent !== workspaceAgent ||
    workspaceAgentSelection.overridden !== workspaceAgentOverridden
  ) {
    // Why: the drawer can open before SSH/local detection settles. Resolve the
    // visible agent before commit so users do not see an unavailable override.
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setWorkspaceAgent(workspaceAgentSelection.agent)
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setWorkspaceAgentOverridden(workspaceAgentSelection.overridden)
  }

  const resolvedWorkspaceAgent = useMemo(
    () =>
      workspaceAgent ??
      pickWorkspaceAgent(runtimeTaskSettings, workspaceDetectedAgentIds, { piBoltAvailable }),
    [runtimeTaskSettings, workspaceAgent, workspaceDetectedAgentIds, piBoltAvailable]
  )
  const workspaceAgentDetectionPending =
    workspaceCreateDraft != null &&
    workspaceCreateTargetRepo != null &&
    !workspaceCreateRequiresSshConnection &&
    workspaceDetectedAgentIds === null

  const resolveCreateSetupDecision = useCallback(
    async (
      repo: RepoSummary,
      override?: Exclude<SetupDecision, 'inherit'>
    ): Promise<
      | { kind: 'decision'; decision: SetupDecision; setupTrust?: RepoHooksResponse['setupTrust'] }
      | {
          kind: 'prompt'
          command: string
          source: string | null | undefined
          setupTrust?: RepoHooksResponse['setupTrust']
        }
    > => {
      if (!client || !tasksSupported) {
        return { kind: 'decision', decision: override ?? 'inherit' }
      }
      const reply = await repoSetupHooksRead.request(client, { repo: `id:${repo.id}` })
      const result = repoSetupHooksRead.interpret(reply)
      const setupCommand = result.hooks?.scripts?.setup?.trim()
      const setupTrust = normalizeSetupHookTrust(result.setupTrust) ?? undefined
      if (!setupCommand) {
        return { kind: 'decision', decision: 'inherit' }
      }
      if (override) {
        return { kind: 'decision', decision: override, setupTrust }
      }
      const setupRunPolicy = result.setupRunPolicy ?? 'run-by-default'
      if (setupRunPolicy === 'ask') {
        return { kind: 'prompt', command: setupCommand, source: result.source, setupTrust }
      }
      return {
        kind: 'decision',
        decision: setupRunPolicy === 'run-by-default' ? 'run' : 'skip',
        setupTrust
      }
    },
    [client, tasksSupported]
  )
  return Object.assign(model, {
    connectWorkspaceSshRepo,
    ensureWorkspaceSshReady,
    workspaceAgentSelection,
    resolvedWorkspaceAgent,
    workspaceAgentDetectionPending,
    resolveCreateSetupDecision
  })
}

export type WorkspaceSshStateModel = ReturnType<typeof useMobileTasksWorkspaceSshState>
