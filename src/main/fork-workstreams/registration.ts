import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { getBranchPrefixIssue } from '../../shared/branch-prefix'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../shared/execution-host'
import type { AgentLaunchIntent } from '../../shared/agent-launch-intent'
import { isAgentLaunchResult } from '../../shared/agent-launch-intent'
import type { AgentJournalMessageItem, AgentJournalToolCallItem } from '../../shared/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { createStructuredAgentSessionOperationId } from '../../shared/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../shared/structured-agent-session-send-mutation'
import { projectStructuredAgentSessionStatus } from '../../shared/structured-agent-session-projection'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import { WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY } from '../../shared/fork-workstreams/pipeline-capability'
import { peerMemberStateSchema } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type { PeerMemberState } from '../../shared/fork-workstreams/workstream-pipeline-types'
import { PIPELINES_CHANGED_CHANNEL } from '../../shared/fork-workstreams/workstreams-bridge-contract'
import { nativeChatSkillEngineFor } from '../../shared/native-chat-shared-skills'
import { resolveNativeChatSessionOptionDefaults } from '../../shared/native-chat-session-option-defaults'
import { ORCHESTRATION_CONTRACT_VERSION, RUNTIME_CAPABILITIES } from '../../shared/protocol-version'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { ALL_TUI_AGENTS } from '../../shared/tui-agent-display-names'
import { normalizeDisabledTuiAgents } from '../../shared/tui-agent-selection'
import {
  folderWorkspaceKey,
  isWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace-scope'
import { executeAgentLaunch } from '../agent-launch/agent-launch-executor'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-mode'
import { resolveLocalGitUsername } from '../git/git-username'
import { getConfiguredBranchPrefix } from '../ipc/worktree-branch-name'
import { sendToTrustedUIRenderer } from '../ipc/ui'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { registerHostTurnObserverListener } from '../native-chat/agent-session-wire/structured-agent-session-turn-observer'
import {
  sharedSkillEngineHomes,
  sharedSkillEngineView,
  staticSharedSkillChannel
} from '../native-chat/shared-skills/shared-skill-engine-view'
import { buildSharedSkillInventory } from '../native-chat/shared-skills/shared-skill-inventory'
import { getActiveNotificationDeliveryService } from '../notifications/notification-delivery-service'
import type { Store } from '../persistence'
import { getSshFilesystemProvider } from '../providers/ssh-filesystem-dispatch'
import { countLiveWorkstreamDispatches } from '../runtime/orchestration/db/dispatch-depth'
import { readAgentSessionRecordStore } from '../runtime/orchestration/structured-session-lineage'
import { lookupQuirkyAgentSession } from '../runtime/orchestration/structured-session-mail-address'
import { setWorkstreamWorkerHooks } from '../runtime/orchestration/workstream-worker-hooks'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RpcContext, RpcRequest } from '../runtime/rpc/core'
import { agentLaunchSurfaceFactory } from '../runtime/rpc/methods/agent-launch-surfaces'
import { agentLaunchWorkspaceFactory } from '../runtime/rpc/methods/agent-launch-worktree-creation'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree,
  structuredAgentSessionCreateIntentFingerprint
} from '../runtime/rpc/methods/structured-agent-session-create'
import { ORCHESTRATION_WORKER_RELEASE_METHODS } from '../runtime/rpc/methods/orchestration/worker/worker-release'
import { ORCHESTRATION_WORKER_STOP_METHODS } from '../runtime/rpc/methods/orchestration/worker/worker-stop'
import { inspectWorkerTerminal } from '../runtime/rpc/methods/orchestration/worker/worker-observation'
import { structuredCallerFor } from '../runtime/rpc/methods/structured-agent-session-gate'
import { resolveUncommittedStructuredCreate } from '../runtime/rpc/methods/structured-agent-session-precommit-refusal'
import {
  bindWorkstreamService,
  setWorkstreamOrchestratorActivityHook
} from '../runtime/rpc/methods/fork-workstreams/workstreams'
import { bindWorkstreamPipelines } from '../runtime/rpc/methods/fork-workstreams/pipelines'
import { setBeforeWorktreeRemovalHook } from '../runtime/workspaces/before-worktree-removal-hook'
import { getOrchestrationMutationExecutor } from '../runtime/rpc/orchestration-mutation-executor'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import {
  createLocalAttachDestination,
  createProviderAttachDestination,
  type AttachFileDestination
} from './workstream-attach-file'
import { createLocalMemberEvidenceReader } from './workstream-close'
import { createWorkstreamSupervision } from './supervisor-registration'
import { forwardWorkstreamChanges } from './workstream-ipc-forward'
import { observeWorktreeRemovals } from './workstream-removal-observer'
import { createPeerAttachDestination } from './workstream-host-writes'
import {
  callPeer,
  remoteFolderExists,
  remoteWorktreeExists,
  repoIdentityOnHost
} from './workstream-host-reads'
import { fetchTrackerBrief } from './workstream-tracker-brief'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import type { TerminalWorkerWait, WorkstreamAgentRole } from './workstream-service-ports'
import type { OrchestratorRuntime } from './workstream-supervisor'
import {
  PipelineGateRunner,
  createLocalWorkspaceResolver,
  createStructuredSessionStatusReader
} from './pipeline-gate-runner'
import { PipelineLockedTests } from './pipeline-locked-tests'
import {
  PipelineMonitor,
  type ObservedStageSession,
  type PendingPromptInfo
} from './pipeline-monitor'
import { PipelineStore } from './pipeline-store'
import { readAgentRows } from './workstream-agent-rows'
import { WorkstreamAuthorship } from './workstream-authorship'
import { workstreamError } from './workstream-escalation-port'
import { registerWorkstreamLifecyclePipelineHooks } from './workstream-lifecycle'
import { WorkstreamPipelines } from './workstream-pipelines'
import { WorkstreamStore, workstreamDirectoryForDataFile } from './workstream-store'

/** The name of the workstream whose home is this workspace, or null before the service exists. */
type WorkstreamNameLookup = (homeWorkspaceKey: WorkspaceKey) => Promise<string | null>

const WORKSTREAMS_GROUP_NAME = 'Workstreams'
const LIVE_WORKER_STATE = /^(starting|ready|start_unknown|stopping|stop_unknown)$/

function selectorFor(workspaceKey: WorkspaceKey): string {
  const scope = parseWorkspaceKey(workspaceKey)
  if (!scope) {
    throw new Error(`Not a workspace key: ${workspaceKey}`)
  }
  // a folder workspace is addressed by its key; a bare folder id resolves as a worktree id and fails
  return scope.type === 'worktree' ? `id:${scope.worktreeId}` : `id:${workspaceKey}`
}

/** The key for a session's workspace, whether its record spells a folder id bare or as a key. */
function workspaceKeyForSession(location: {
  workspaceKind: string
  workspaceId: string
}): WorkspaceKey {
  if (location.workspaceKind !== 'folder') {
    return worktreeWorkspaceKey(location.workspaceId)
  }
  const scope = parseWorkspaceKey(location.workspaceId)
  return folderWorkspaceKey(
    scope?.type === 'folder' ? scope.folderWorkspaceId : location.workspaceId
  )
}

/** Whether a member's worktree is still on its owning host; `'unverified'` when that host could not say. */
async function memberExistsOnHost(
  runtime: QuirkyRuntimeService,
  member: Parameters<WorkstreamPorts['memberExists']>[0]
): Promise<boolean | 'unverified'> {
  const scope = parseWorkspaceKey(member.workspaceKey)
  if (scope?.type === 'folder') {
    // a paired runtime keeps its own folder catalog; this runtime's list says nothing about it
    if (parseExecutionHostId(member.hostId)?.kind === 'runtime') {
      return remoteFolderExists(runtime, member)
    }
    return runtime.listFolderWorkspaces().some((entry) => entry.id === scope.folderWorkspaceId)
  }
  if (member.hostId === LOCAL_EXECUTION_HOST_ID) {
    try {
      await runtime.showManagedWorktree(selectorFor(member.workspaceKey))
      return true
    } catch (error) {
      return !(error instanceof Error && error.message === 'selector_not_found')
    }
  }
  return remoteWorktreeExists(runtime, member)
}

function liveWorkerRows(runtime: QuirkyRuntimeService, runId: string) {
  const db = runtime.getOrchestrationDb()
  return db
    .listWorkerTerminalResources({ runId })
    .filter(
      (row) =>
        LIVE_WORKER_STATE.test(row.workerState) ||
        (row.workerState === 'unsupervised' &&
          /^(pending|dispatched)$/.test(row.dispatchStatus) &&
          db.getFederatedDispatch(row.dispatchId) !== undefined)
    )
}

/** Calls a worker method in-process through the mutation executor, as the orchestration CLI does. */
async function runWorkerMutation<TParams>(
  runtime: QuirkyRuntimeService,
  method: {
    name: string
    params: { parse(value: unknown): TParams } | null
    handler: (params: TParams, context: RpcContext) => unknown
  },
  dispatchId: string
): Promise<void> {
  const params = method.params?.parse({ dispatch: dispatchId })
  if (params === undefined) {
    return
  }
  const id = `workstream-close-${randomUUID()}`
  const request: RpcRequest = {
    id,
    authToken: '',
    method: method.name,
    params,
    orchestrationRequestId: id,
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
  }
  await getOrchestrationMutationExecutor(runtime).run(request, params, (mutation) =>
    method.handler(params, { runtime, orchestrationMutation: mutation?.identity })
  )
}

function workerWorkspaceKey(worktreeId: string): WorkspaceKey {
  return isWorkspaceKey(worktreeId) ? worktreeId : worktreeWorkspaceKey(worktreeId)
}

/**
 * Stops the live workers of the Run, then releases their terminals; returns how many are no longer
 * live. `workspaceKeys` narrows it to workers sitting in those workspaces.
 */
async function releaseLiveWorkers(
  runtime: QuirkyRuntimeService,
  runId: string,
  workspaceKeys?: readonly string[]
): Promise<number> {
  const wanted = workspaceKeys ? new Set<string>(workspaceKeys) : null
  const live = liveWorkerRows(runtime, runId).filter(
    (row) => !wanted || (row.worktreeId && wanted.has(workerWorkspaceKey(row.worktreeId)))
  )
  for (const { dispatchId } of live) {
    try {
      for (const method of ORCHESTRATION_WORKER_STOP_METHODS) {
        await runWorkerMutation(runtime, method, dispatchId)
      }
      for (const method of ORCHESTRATION_WORKER_RELEASE_METHODS) {
        if (method.name === 'orchestration.workerRelease') {
          await runWorkerMutation(runtime, method, dispatchId)
        }
      }
    } catch (error) {
      console.warn('[workstreams] could not stop a live worker', dispatchId, error)
    }
  }
  const stillLive = new Set(liveWorkerRows(runtime, runId).map((row) => row.dispatchId))
  return live.filter((row) => !stillLive.has(row.dispatchId)).length
}

/** Which of the Run's local terminal workers sit parked on a prompt that needs a person. */
async function readTerminalWorkerWaits(
  runtime: QuirkyRuntimeService,
  runId: string
): Promise<TerminalWorkerWait[]> {
  const db = runtime.getOrchestrationDb()
  const waits: TerminalWorkerWait[] = []
  for (const row of liveWorkerRows(runtime, runId)) {
    if (!LIVE_WORKER_STATE.test(row.workerState) || !row.agentTerminalHandle || !row.worktreeId) {
      continue
    }
    const observation = await inspectWorkerTerminal(runtime, db, row.dispatchId)
    waits.push({
      dispatchId: row.dispatchId,
      workspaceKey: workerWorkspaceKey(row.worktreeId),
      waiting: observation.exact && Boolean(observation.agentWait)
    })
  }
  return waits
}

/** Names an agent's chat after its workstream, so its tab and header do not show the launch prompt. */
async function nameWorkstreamChat(
  workstreamName: string | null,
  sessionId: string,
  role: WorkstreamAgentRole
): Promise<void> {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store || !workstreamName) {
    return
  }
  try {
    await store.setConversationName(
      sessionId,
      role === 'liaison' ? `${workstreamName} · Liaison` : workstreamName
    )
  } catch (error) {
    console.warn('[workstreams] could not name the chat', sessionId, error)
  }
}

async function launchOrchestratorInProcess(
  runtime: QuirkyRuntimeService,
  args: Parameters<WorkstreamPorts['launchOrchestrator']>[0],
  workstreamNameFor: WorkstreamNameLookup
): Promise<void> {
  const { agent } = args
  const role = args.role ?? 'orchestrator'
  if (!isTuiAgent(agent)) {
    throw new Error(`Unsupported ${role} agent: ${agent}`)
  }
  const scope = await runtime.showTerminalWorkspaceLaunchScope(selectorFor(args.homeWorkspaceKey))
  const intent: AgentLaunchIntent = {
    agent,
    target: {
      kind: 'existing',
      worktree: scope.id,
      workspacePath: scope.path,
      connectionId: scope.connectionId
    },
    prompt: { text: args.prompt, delivery: 'submit' },
    ...(args.model ? { sessionOptions: { model: args.model } } : {}),
    sessionId: args.sessionId,
    surface: 'chat'
  }
  // a host-initiated launch has no calling client; the agent's tab must not take focus
  const context: RpcContext = { runtime }
  const result = await executeAgentLaunch({
    runtime,
    intent,
    surfaces: agentLaunchSurfaceFactory(context, undefined, undefined, false, undefined, {
      early: null,
      presentation: 'background'
    }),
    workspaces: agentLaunchWorkspaceFactory(context, agent)
  })
  if (result.outcome.kind !== 'structured') {
    throw new Error(`The ${role} needs a chat session, but the agent launched as a terminal.`)
  }
  await nameWorkstreamChat(await workstreamNameFor(args.homeWorkspaceKey), args.sessionId, role)
}

/** Continues the provider conversation of a dead orchestrator or liaison as a new chat in the home folder. */
async function resumeOrchestratorInProcess(
  runtime: QuirkyRuntimeService,
  args: Parameters<OrchestratorRuntime['resume']>[0],
  workstreamNameFor: WorkstreamNameLookup
): Promise<void> {
  const worktree = selectorFor(args.homeWorkspaceKey)
  const resumeFrom = { providerSessionId: args.providerSessionId }
  const options = args.model ? { model: args.model } : undefined
  const baseEnvelope = {
    sessionId: args.sessionId,
    clientOperationId: randomUUID(),
    expectedRuntimeFence: null,
    payloadFingerprint: ''
  }
  const envelope = {
    ...baseEnvelope,
    payloadFingerprint: structuredAgentSessionCreateIntentFingerprint({
      envelope: baseEnvelope,
      worktree,
      agent: args.agent,
      resumeFrom,
      ...(options ? { options } : {})
    })
  }
  // a host-initiated create has no calling client; the agent's tab must not take focus
  const caller = structuredCallerFor({ runtime })
  const prepared = await resolveUncommittedStructuredCreate(() =>
    prepareStructuredAgentSessionCreateForWorktree({
      runtime,
      ensureHost: async () => {
        await runtime.ensureStructuredAgentSessionHost()
        const host = getStructuredAgentSessionHost()
        if (!host) {
          throw new Error('The agent session host is not installed.')
        }
        return host
      },
      envelope,
      worktree,
      agent: args.agent,
      caller,
      resumeFrom,
      ...(options ? { options } : {})
    })
  )
  if ('refusal' in prepared) {
    throw new Error(prepared.refusal.message)
  }
  const result = await commitStructuredAgentSessionCreate({
    runtime,
    caller,
    prepared,
    activate: false
  })
  if (!result.ok) {
    throw new Error(result.refusal.message)
  }
  await nameWorkstreamChat(
    await workstreamNameFor(args.homeWorkspaceKey),
    args.sessionId,
    args.role ?? 'orchestrator'
  )
}

async function memberWorkspacePath(
  runtime: QuirkyRuntimeService,
  workspaceKey: WorkspaceKey
): Promise<string> {
  const scope = parseWorkspaceKey(workspaceKey)
  if (scope?.type === 'folder') {
    const folder = runtime
      .listFolderWorkspaces()
      .find((entry) => entry.id === scope.folderWorkspaceId)
    if (!folder) {
      throw new Error('workspace_not_found')
    }
    return folder.folderPath
  }
  return (await runtime.showManagedWorktree(selectorFor(workspaceKey))).path
}

/** Where a worker's workspace is written: this machine, an SSH target through its provider, or a paired runtime through its file methods. */
async function attachDestinationFor(
  runtime: QuirkyRuntimeService,
  member: Parameters<WorkstreamPorts['attachDestination']>[0]
): Promise<AttachFileDestination> {
  const host = parseExecutionHostId(member.hostId)
  if (host?.kind === 'runtime') {
    const scope = parseWorkspaceKey(member.workspaceKey)
    return createPeerAttachDestination(runtime, host.environmentId, {
      selector: selectorFor(member.workspaceKey),
      folderWorkspaceId: scope?.type === 'folder' ? scope.folderWorkspaceId : null
    })
  }
  const root = await memberWorkspacePath(runtime, member.workspaceKey)
  if (host?.kind === 'local') {
    return createLocalAttachDestination(root)
  }
  const provider = host?.kind === 'ssh' ? getSshFilesystemProvider(host.targetId) : undefined
  if (!provider) {
    throw new PublicRpcError(
      'unavailable',
      'unsupported',
      [],
      undefined,
      'Files can be attached only to workspaces on this machine, an SSH target or a paired runtime.'
    )
  }
  return createProviderAttachDestination(root, provider)
}

function createWorkstreamPorts(
  runtime: QuirkyRuntimeService,
  store: Store,
  rollup: NonNullable<WorkstreamPorts['rollup']>,
  workstreamNameFor: WorkstreamNameLookup
): WorkstreamPorts {
  return {
    rollup,
    workspaceDir: () => store.getSettings().workspaceDir,
    branchPrefix: async (folderPath) => {
      const settings = store.getSettings()
      const username =
        settings.branchPrefix === 'git-username' ? await resolveLocalGitUsername(folderPath) : null
      const prefix = getConfiguredBranchPrefix(settings, username)
      return prefix && getBranchPrefixIssue(prefix) === null ? prefix : null
    },
    fetchTracker: (tracker) => fetchTrackerBrief(runtime, tracker),
    ensureProjectGroup: async (parentPath) => {
      const existing = runtime.listProjectGroups().find((group) => group.parentPath === parentPath)
      if (existing) {
        return existing.id
      }
      return (
        await runtime.createProjectGroup({
          name: WORKSTREAMS_GROUP_NAME,
          parentPath,
          createdFrom: 'manual'
        })
      ).id
    },
    createFolderWorkspace: async (args) => {
      const created = await runtime.createFolderWorkspace({
        projectGroupId: args.projectGroupId,
        name: args.name,
        folderPath: args.folderPath
      })
      return { id: created.id }
    },
    removeFolderWorkspace: async (id) => {
      await runtime.deleteFolderWorkspace(id)
    },
    mintOrchestratorSessionId: (agent) => createStructuredAgentSessionId(agent, randomUUID),
    createRun: ({ objective, coordinatorSessionId, workstreamId }) => {
      if (!isQuirkySessionId(coordinatorSessionId)) {
        throw new Error(`Not a Quirky session id: ${coordinatorSessionId}`)
      }
      return runtime.getOrchestrationDb().createRun({
        objective,
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorQuirkySessionId: coordinatorSessionId,
        ...(workstreamId === undefined ? {} : { workstreamId })
      }).id
    },
    launchOrchestrator: (args) => launchOrchestratorInProcess(runtime, args, workstreamNameFor),
    stopOrchestrator: async (agentSessionId) => {
      await getStructuredAgentSessionHost()?.close(agentSessionId, 'user-close')
    },
    removeMember: async (member) => {
      await runtime.removeManagedWorktree(selectorFor(member.workspaceKey), {
        force: true,
        waitForBackgroundRemoval: true,
        ...(member.hostId === LOCAL_EXECUTION_HOST_ID ? {} : { hostId: member.hostId })
      })
    },
    memberExists: (member) => memberExistsOnHost(runtime, member),
    repoIdentity: (repo) => repoIdentityOnHost(runtime, repo),
    sessionWorkspace: async (sessionId) => {
      const records = readAgentSessionRecordStore()
      const found = records ? lookupQuirkyAgentSession(records, sessionId) : null
      if (found?.kind !== 'found') {
        return null
      }
      const { location } = found.record
      return {
        hostId: location.executionHostId,
        workspaceKey: workspaceKeyForSession(location)
      }
    },
    attachDestination: (member) => attachDestinationFor(runtime, member),
    readMemberEvidence: createLocalMemberEvidenceReader(runtime),
    liveWorkerCount: (runId) => {
      try {
        return countLiveWorkstreamDispatches(runtime.getOrchestrationDb(), runId)
      } catch {
        return 0
      }
    },
    releaseWorkers: (runId, workspaceKeys) => releaseLiveWorkers(runtime, runId, workspaceKeys),
    terminalWorkersWaiting: (runId) => readTerminalWorkerWaits(runtime, runId)
  }
}

/**
 * Builds the workstream service for this runtime, installs the orchestration hooks it answers,
 * and forwards its changes to the window and to paired clients. Does nothing when the build does
 * not advertise the capability.
 */
export function startWorkstreams(
  runtime: QuirkyRuntimeService,
  store: Store,
  isServeMode: boolean
): WorkstreamService | null {
  if (!RUNTIME_CAPABILITIES.some((capability) => capability === WORKSTREAMS_RUNTIME_CAPABILITY)) {
    return null
  }
  const supervision = createWorkstreamSupervision(runtime)
  let startedService: WorkstreamService | null = null
  const workstreamNameFor: WorkstreamNameLookup = async (homeWorkspaceKey) => {
    // a reopen launches before the record leaves the archive list
    for (const archived of [false, true]) {
      const match = (await startedService?.list({ archived }))?.find(
        (entry) => entry.home.workspaceKey === homeWorkspaceKey
      )
      if (match) {
        return match.name
      }
    }
    return null
  }
  const ports = createWorkstreamPorts(runtime, store, supervision.rollup, workstreamNameFor)
  const service = new WorkstreamService({
    store: new WorkstreamStore(workstreamDirectoryForDataFile(store.getDataFile())),
    ports
  })
  startedService = service
  bindWorkstreamService(runtime, service)
  setWorkstreamWorkerHooks(service.workerHooks())
  observeWorktreeRemovals(runtime, service)
  setBeforeWorktreeRemovalHook((args) => service.captureRemovalEvidence(args))
  forwardWorkstreamChanges(service, {
    ...(isServeMode ? {} : { send: sendToTrustedUIRenderer }),
    notifyRemoteClients: () => runtime.notifyReposChangedForRemoteClients()
  })
  const userDataDir = dirname(store.getDataFile())
  const pipelineStore = new PipelineStore(() => store.getSettings().workspaceDir)
  pipelineStore.watch()
  pipelineStore.onChanged(() => {
    if (!isServeMode) {
      sendToTrustedUIRenderer(PIPELINES_CHANGED_CHANNEL, undefined)
    }
    try {
      runtime.notifyReposChangedForRemoteClients()
    } catch (error) {
      console.error('[pipelines] failed to notify remote clients of pipeline change', error)
    }
  })

  const resolveLocalWorkspace = createLocalWorkspaceResolver(runtime)
  const listStructuredSessionStatuses = createStructuredSessionStatusReader(
    getStructuredAgentSessionHost
  )

  const authorship = new WorkstreamAuthorship({
    workstreams: {
      get: (id) => service.get(id),
      mutate: (id, change) => service.mutate(id, change),
      activeIds: async () => (await service.list({})).map((summary) => summary.id)
    },
    resolveMemberPath: async (member) => {
      if (member.hostId !== LOCAL_EXECUTION_HOST_ID) {
        return null
      }
      const resolved = await resolveLocalWorkspace(member.workspaceKey)
      return resolved?.path ?? null
    },
    workspaceKeyForDirectory: (directory) => {
      const folder = runtime.listFolderWorkspaces().find((entry) => entry.folderPath === directory)
      return folder ? folderWorkspaceKey(folder.id) : null
    },
    sessionInfo: (sessionId) => {
      const record =
        getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) ??
        readAgentSessionRecordStore()?.getRecord(sessionId)
      if (!record) {
        return null
      }
      return {
        agent: record.provider,
        model: typeof record.options?.model === 'string' ? record.options.model : null,
        workspaceKey: workspaceKeyForSession(record.location)
      }
    }
  })
  registerHostTurnObserverListener(authorship.turnListener)

  const hasPeerCapability = async (environmentId: string, capability: string): Promise<boolean> => {
    try {
      const raw = await callPeer(runtime, environmentId, 'status.get', undefined, 15_000)
      return (
        typeof raw === 'object' &&
        raw !== null &&
        'capabilities' in raw &&
        Array.isArray(raw.capabilities) &&
        raw.capabilities.includes(capability)
      )
    } catch {
      return false
    }
  }

  const readPeerMemberState = async (
    hostId: string,
    workspaceKey: string,
    base?: string
  ): Promise<PeerMemberState | null> => {
    const host = parseExecutionHostId(hostId)
    if (host?.kind !== 'runtime') {
      return null
    }
    if (!(await hasPeerCapability(host.environmentId, WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY))) {
      return null
    }
    try {
      const raw = await callPeer(runtime, host.environmentId, 'pipeline.readMemberState', {
        workspaceKey,
        ...(base ? { base } : {})
      })
      return peerMemberStateSchema.parse(raw)
    } catch {
      return null
    }
  }

  const lockedTests = new PipelineLockedTests(userDataDir)
  const gateRunner = new PipelineGateRunner({
    userDataDir,
    lockedTests,
    resolveLocalWorkspace,
    readAgentRows: () => readAgentRows(runtime),
    listStructuredSessionStatuses,
    turnsStartedIn: (workspaceKey) => authorship.turnsStartedIn(workspaceKey),
    getHostedReviewForBranch: (args) => runtime.getHostedReviewForBranch(args),
    peer: {
      hasCapability: hasPeerCapability,
      callPeer: (environmentId, method, params, timeoutMs) =>
        callPeer(runtime, environmentId, method, params, timeoutMs)
    }
  })

  const pipelineHostCaller = { callerKey: 'host:workstream-pipelines' } as const
  const sendStructuredTurn = async (sessionId: string, text: string): Promise<{ ok: boolean }> => {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return { ok: false }
    }
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    }
    const mutation = structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID, Date.now()),
      expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
      body
    })
    const result = await host.send(pipelineHostCaller, mutation)
    return { ok: result.ok }
  }

  const cancelStructuredTurn = async (sessionId: string, turnId?: string): Promise<unknown> => {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return { ok: false }
    }
    const fields = turnId !== undefined ? { turnId } : {}
    const envelope = {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID, Date.now()),
      expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.cancel',
        sessionId,
        fields
      })
    }
    return host.cancel(pipelineHostCaller, {
      envelope,
      ...(turnId !== undefined ? { turnId } : {})
    })
  }

  const stopSession = async (sessionId: string): Promise<void> => {
    if (isQuirkySessionId(sessionId)) {
      await getStructuredAgentSessionHost()?.close(sessionId, 'user-close')
      return
    }
    await runtime.closeTerminal(sessionId).catch(() => undefined)
  }

  const isSessionAlive = (sessionId: string): boolean => {
    if (isQuirkySessionId(sessionId)) {
      const record =
        getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) ??
        readAgentSessionRecordStore()?.getRecord(sessionId)
      return Boolean(record && !record.lease.deathEvidence)
    }
    return (runtime.getAgentStatusSnapshotFn?.() ?? []).some(
      (row) => row.paneKey === sessionId || row.terminalHandle === sessionId
    )
  }

  const structuredSet = new Set(REGISTERED_STRUCTURED_AGENTS)

  let pipelines!: WorkstreamPipelines
  let monitor!: PipelineMonitor

  const startedSupervision = supervision.start({
    service,
    ports,
    resumeOrchestrator: (args) => resumeOrchestratorInProcess(runtime, args, workstreamNameFor),
    onDecisionsReady: async () => {
      await gateRunner.reconcilePeerGateRuns().catch((error) => {
        console.warn('[pipelines] peer gate reconciliation failed', error)
      })
      await pipelines.start().catch((error) => {
        console.warn('[pipelines] pipeline reconciliation failed', error)
      })
      monitor.start()
    }
  })

  pipelines = new WorkstreamPipelines({
    workstreams: {
      get: (id) => service.get(id),
      mutate: (id, change) => service.mutate(id, change),
      activeIds: async () => (await service.list({})).map((summary) => summary.id),
      resolveId: (id, caller) => service.resolveId(id, caller)
    },
    pipelines: pipelineStore,
    decisions: startedSupervision.decisions,
    gateRunner,
    signal: (workstreamId, signal, target) =>
      startedSupervision.supervisor.signal(workstreamId, signal, target),
    resolveLocalWorkspace,
    resolveAnchorRepoPath: (repoId) => store.getRepo(repoId)?.path ?? null,
    enabledAgents: () => {
      const settings = store.getSettings()
      const disabled = normalizeDisabledTuiAgents(settings.disabledTuiAgents)
      return ALL_TUI_AGENTS.filter((agent) => !disabled.includes(agent)).map((agent) => {
        const defaults = resolveNativeChatSessionOptionDefaults(
          settings.nativeChatSessionOptions,
          agent
        )
        return {
          agent,
          defaultModel: typeof defaults?.model === 'string' ? defaults.model : null,
          isStructuredNativeChat: structuredSet.has(agent)
        }
      })
    },
    tierOverrides: () => store.getSettings().pipelineTierOverrides,
    skillAvailability: async ({ skill, homePath, memberPath }) => {
      const targetDir = memberPath ?? homePath
      const home = homedir()
      const homes = sharedSkillEngineHomes({ homeDir: home })
      const inventory = await buildSharedSkillInventory({
        homeDir: home,
        workspacePath: targetDir,
        homes,
        unsharedSkillPaths: store.getSettings().nativeChatUnsharedSkills ?? [],
        quirkySkillsRoot: null
      })
      const existsOnHost = inventory.skills.some(
        (entry) =>
          entry.displayName === skill ||
          entry.frontmatterName === skill ||
          entry.key === skill
      )
      return {
        existsOnHost,
        forAgent: (agent) => {
          const engine = nativeChatSkillEngineFor(agent)
          const isStructured = structuredSet.has(agent)
          const channel = isStructured ? staticSharedSkillChannel(engine) : 'none'
          const view = sharedSkillEngineView(inventory, engine, channel, homes, targetDir, home)
          const match = view.entries.find(
            (entry) =>
              entry.skill.displayName === skill ||
              entry.skill.frontmatterName === skill ||
              entry.skill.key === skill
          )
          if (!match) {
            return { canLoad: false, reason: `Skill "${skill}" is not available for ${agent}.` }
          }
          if (!isStructured && match.state !== 'native') {
            return {
              canLoad: false,
              reason: `${agent} has no structured session and "${skill}" is not native to it.`
            }
          }
          if (match.state === 'pickToUse' && !match.skill.shared) {
            return {
              canLoad: false,
              reason: `Skill "${skill}" is neither shared nor native to ${engine}.`
            }
          }
          return { canLoad: true }
        }
      }
    },
    launchWorker: async (args) => {
      const targetKey = args.member ? args.member.workspaceKey : args.workstream.home.workspaceKey
      if (args.member && parseExecutionHostId(args.member.hostId)?.kind === 'runtime') {
        const host = parseExecutionHostId(args.member.hostId)!
        if (host.kind !== 'runtime') {
          throw new Error(`Unsupported remote host: ${args.member.hostId}`)
        }
        const raw = await callPeer(runtime, host.environmentId, 'agent.launch', {
          agent: args.agent,
          target: { kind: 'existing', worktree: selectorFor(args.member.workspaceKey) },
          prompt: { text: args.brief, delivery: 'submit' },
          ...(args.model || args.effort
            ? {
                sessionOptions: {
                  ...(args.model ? { model: args.model } : {}),
                  ...(args.effort ? { effort: args.effort } : {})
                }
              }
            : {}),
          surface: 'terminal'
        })
        if (!isAgentLaunchResult(raw) || raw.outcome.kind !== 'terminal') {
          throw new Error('Remote stage session did not launch a terminal worker.')
        }
        await authorship.recordTerminalWorker({
          workstreamId: args.workstream.id,
          memberKey: args.member.workspaceKey,
          sessionId: raw.outcome.handle,
          agent: args.agent,
          model: args.model
        })
        return { sessionId: raw.outcome.handle }
      }

      const scope = await runtime.showTerminalWorkspaceLaunchScope(selectorFor(targetKey))
      const sessionOptions = {
        ...(args.model ? { model: args.model } : {}),
        ...(args.effort ? { effort: args.effort } : {}),
        ...(args.readOnly ? { permissionMode: 'ask' } : {})
      }
      const sessionId =
        args.surface === 'chat' ? createStructuredAgentSessionId(args.agent, randomUUID) : undefined
      const intent: AgentLaunchIntent = {
        agent: args.agent,
        target: {
          kind: 'existing',
          worktree: scope.id,
          workspacePath: scope.path,
          connectionId: scope.connectionId
        },
        prompt: { text: args.brief, delivery: 'submit' },
        ...(Object.keys(sessionOptions).length > 0 ? { sessionOptions } : {}),
        ...(sessionId ? { sessionId } : {}),
        surface: args.surface
      }
      const context: RpcContext = { runtime }
      const result = await executeAgentLaunch({
        runtime,
        intent,
        surfaces: agentLaunchSurfaceFactory(context, undefined, undefined, false, undefined, {
          early: null,
          presentation: 'background'
        }),
        workspaces: agentLaunchWorkspaceFactory(context, args.agent)
      })
      if (result.outcome.kind === 'structured') {
        const storeHost = getStructuredAgentSessionHost()?.deps.store
        await storeHost
          ?.setConversationName(
            result.outcome.sessionId,
            `${args.workstream.name} · ${args.stage.name}`
          )
          .catch(() => undefined)
        return { sessionId: result.outcome.sessionId }
      }
      await authorship.recordTerminalWorker({
        workstreamId: args.workstream.id,
        memberKey: targetKey,
        sessionId: result.outcome.handle,
        agent: args.agent,
        model: args.model
      })
      return { sessionId: result.outcome.handle }
    },
    sendTurn: sendStructuredTurn,
    isSessionAlive,
    stopSession,
    userDataDir,
    readPeerMemberState,
    isMemberBusy: (workspaceKey) => gateRunner.isMemberBusy(workspaceKey),
    retireWithdrawnAsks: (workstream, withdrawn) =>
      startedSupervision.retireWithdrawnAsks(workstream, withdrawn),
    forwardWorkerAnswer: async (sessionId, answer) => {
      if (isQuirkySessionId(sessionId)) {
        const host = getStructuredAgentSessionHost()
        if (host) {
          const snapshot = await host.journalSnapshot(sessionId).catch(() => null)
          const pending = snapshot
            ? snapshot.items
                .toReversed()
                .find(
                  (item) =>
                    (item.body.kind === 'approval' || item.body.kind === 'question') &&
                    item.body.resolution.state === 'pending'
                )
            : undefined
          if (pending && (pending.body.kind === 'approval' || pending.body.kind === 'question')) {
            const optionId = answer.optionId ?? (answer.text ? undefined : answer.label)
            const fields = {
              itemId: pending.itemId,
              expectedRevision: pending.revision,
              kind: pending.body.kind,
              ...(optionId !== undefined ? { optionId } : {})
            }
            const envelope = {
              sessionId,
              clientOperationId: createStructuredAgentSessionOperationId(randomUUID, Date.now()),
              expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
              payloadFingerprint: computeAgentSessionPayloadFingerprint({
                method:
                  pending.body.kind === 'approval'
                    ? 'agentSession.respondToApproval'
                    : 'agentSession.respondToQuestion',
                sessionId,
                fields
              })
            }
            await host.respondToPrompt(pipelineHostCaller, { ...fields, envelope })
            return
          }
        }
        await sendStructuredTurn(sessionId, answer.text ?? answer.label)
        return
      }
      await runtime.sendTerminal(
        sessionId,
        { text: answer.text ?? answer.label, enter: true },
        { inputKind: 'driving' }
      )
    },
    onTimersReset: (_workstreamId, sessionId) => {
      monitor.resetSessionTimers(sessionId)
    },
    onSessionStopped: (_workstreamId, sessionId) => {
      monitor.removeSession(sessionId)
    }
  })

  monitor = new PipelineMonitor({
    workstreams: {
      get: (id) => service.get(id),
      mutate: (id, change) => service.mutate(id, change),
      activeIds: async () => (await service.list({})).map((summary) => summary.id)
    },
    decisions: startedSupervision.decisions,
    signal: (workstreamId, signal, target) =>
      startedSupervision.supervisor.signal(workstreamId, signal, target),
    observeSession: async (binding): Promise<ObservedStageSession> => {
      if (binding.surface !== 'chat') {
        const rows = readAgentRows(runtime)
        const match = rows.find((row) => row.paneKey === binding.sessionId)
        if (!match) {
          return { alive: false, status: 'idle' }
        }
        const status =
          match.phase === 'working'
            ? 'working'
            : match.phase === 'needs-you'
              ? 'attention'
              : 'idle'
        return { alive: true, status }
      }
      const host = getStructuredAgentSessionHost()
      if (!host) {
        const record = readAgentSessionRecordStore()?.getRecord(binding.sessionId)
        return { alive: Boolean(record && !record.lease.deathEvidence), status: 'idle' }
      }
      const record = host.deps.store.getRecord(binding.sessionId)
      if (!record || record.lease.deathEvidence) {
        return { alive: false, status: 'idle' }
      }
      const snapshot = await host.journalSnapshot(binding.sessionId).catch(() => null)
      if (!snapshot) {
        return { alive: true, status: 'idle' }
      }
      const status = projectStructuredAgentSessionStatus(
        snapshot.items,
        snapshot.submissions,
        record.lease.runtimeFence
      )
      const toolCalls: AgentJournalToolCallItem[] = []
      let lastActivityAt: number | null = null
      let latestTurnId: string | null = null
      let hasCompletedTurn = false
      for (const item of snapshot.items) {
        if (item.observedAt > (lastActivityAt ?? 0)) {
          lastActivityAt = item.observedAt
        }
        if (item.body.kind === 'tool-call') {
          toolCalls.push(item.body)
        }
        const turn = readAgentJournalTurn(item.body)
        if (turn) {
          latestTurnId = turn.turnId
          if (turn.state !== 'running') {
            hasCompletedTurn = true
          }
        }
      }
      return {
        alive: true,
        status,
        lastActivityAt,
        turnId: latestTurnId,
        hasCompletedTurn,
        toolCalls
      }
    },
    readPendingPrompt: async (sessionId): Promise<PendingPromptInfo | null> => {
      if (!isQuirkySessionId(sessionId)) {
        return null
      }
      const host = getStructuredAgentSessionHost()
      const snapshot = await host?.journalSnapshot(sessionId).catch(() => null)
      if (!snapshot) {
        return null
      }
      for (let i = snapshot.items.length - 1; i >= 0; i -= 1) {
        const body = snapshot.items[i]?.body
        if (body?.kind === 'approval' && body.resolution.state === 'pending') {
          return {
            question: body.title || body.detail || 'Approval requested',
            options: body.options.map((option) => ({
              id: option.id,
              label: option.label,
              ...(option.description ? { description: option.description } : {})
            }))
          }
        }
        if (body?.kind === 'question' && body.resolution.state === 'pending') {
          return {
            question: body.question,
            options: body.options.map((option) => ({
              id: option.id,
              label: option.label,
              ...(option.description ? { description: option.description } : {})
            }))
          }
        }
      }
      return null
    },
    resolveLocalWorkspace,
    readPeerMemberState: (hostId, workspaceKey) => readPeerMemberState(hostId, workspaceKey),
    cancelTurn: cancelStructuredTurn,
    stopTerminalTurn: (sessionId) =>
      runtime.sendTerminal(
        sessionId,
        { text: '', enter: false, interrupt: true },
        { inputKind: 'driving' }
      ),
    oldestUnreadSignalAt: (runId) => startedSupervision.oldestUnreadStageSignalAt(runId),
    isOrchestratorWorking: async (workstream) => {
      const orchId = workstream.orchestrator.agentSessionId
      if (!orchId) {
        return false
      }
      const host = getStructuredAgentSessionHost()
      if (host) {
        return await host.isWorking(orchId).catch(() => false)
      }
      return false
    },
    fenceOrchestratorMailbox: (runId) => startedSupervision.fenceOrchestratorMailbox(runId),
    notifyOrchestratorUnresponsive: (workstream, stage) => {
      void Promise.resolve(
        getActiveNotificationDeliveryService()?.dispatch({
          source: 'pending-ask',
          title: `${workstream.name}: waiting on orchestrator`,
          body: `Orchestrator has not responded on ${stage.name}`,
          notificationId: `workstream-unresponsive-${workstream.id}`,
          attentionKey: `workstream-unresponsive:${workstream.id}`,
          worktreeId: workstream.home.workspaceKey,
          isActiveWorktree: false
        })
      ).catch(() => undefined)
    },
    dismissOrchestratorUnresponsiveNotice: (workstreamId) => {
      startedSupervision.dismissNotification(`workstream-unresponsive-${workstreamId}`)
    }
  })

  startedSupervision.decisions.setStageHooks(pipelines.stageHooks())
  startedSupervision.supervisor.setPipelineMonitor(monitor)
  bindWorkstreamPipelines(runtime, {
    store: pipelineStore,
    pipelines,
    gateRunner,
    monitor
  })
  setWorkstreamOrchestratorActivityHook((workstreamId) => {
    void monitor.acknowledgeOrchestratorActivity(workstreamId).catch(() => undefined)
  })
  registerWorkstreamLifecyclePipelineHooks(ports, {
    validatePipelineBeforeCreate: async (pipelineId) => {
      const entry = await pipelineStore.get(pipelineId)
      if (!entry.valid || !entry.definition) {
        throw workstreamError('pipeline_invalid', `Pipeline "${pipelineId}" is invalid.`, {
          issues: entry.issues
        })
      }
    },
    onPipelineApplyOnCreate: async (workstreamId, pipelineId) => {
      await pipelines.apply(workstreamId, { pipelineId }, { agentSessionId: null, userTransport: true })
    },
    onWorkstreamClosed: async (workstream) => {
      const run = workstream.pipelineRun
      if (!run) {
        return
      }
      for (const stageState of Object.values(run.stages)) {
        for (const binding of stageState.sessions) {
          if (binding.endedAt === null) {
            await stopSession(binding.sessionId).catch(() => undefined)
            monitor.removeSession(binding.sessionId)
          }
        }
      }
    }
  })
  return service
}
