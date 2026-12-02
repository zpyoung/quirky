import { randomUUID } from 'node:crypto'
import { getBranchPrefixIssue } from '../../shared/branch-prefix'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../shared/execution-host'
import type { AgentLaunchIntent } from '../../shared/agent-launch-intent'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import { ORCHESTRATION_CONTRACT_VERSION, RUNTIME_CAPABILITIES } from '../../shared/protocol-version'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { isTuiAgent } from '../../shared/tui-agent-config'
import {
  folderWorkspaceKey,
  isWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace-scope'
import { executeAgentLaunch } from '../agent-launch/agent-launch-executor'
import { resolveLocalGitUsername } from '../git/git-username'
import { getConfiguredBranchPrefix } from '../ipc/worktree-branch-name'
import { sendToTrustedUIRenderer } from '../ipc/ui'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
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
import { bindWorkstreamService } from '../runtime/rpc/methods/fork-workstreams/workstreams'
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
  remoteFolderExists,
  remoteWorktreeExists,
  repoIdentityOnHost
} from './workstream-host-reads'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import type { TerminalWorkerWait } from './workstream-service-ports'
import type { OrchestratorRuntime } from './workstream-supervisor'
import { WorkstreamStore, workstreamDirectoryForDataFile } from './workstream-store'

/** The name of the workstream whose home is this workspace, or null before the service exists. */
type WorkstreamNameLookup = (homeWorkspaceKey: WorkspaceKey) => Promise<string | null>

const WORKSTREAMS_GROUP_NAME = 'Workstreams'
const NOT_FOUND_MESSAGE = /not[ _]?found|404|does not exist/i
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

/** Names the orchestrator's chat after its workstream, so its tab and header do not show the launch prompt. */
async function nameOrchestratorChat(
  workstreamName: string | null,
  sessionId: string
): Promise<void> {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store || !workstreamName) {
    return
  }
  try {
    await store.setConversationName(sessionId, workstreamName)
  } catch (error) {
    console.warn('[workstreams] could not name the orchestrator chat', sessionId, error)
  }
}

async function launchOrchestratorInProcess(
  runtime: QuirkyRuntimeService,
  args: Parameters<WorkstreamPorts['launchOrchestrator']>[0],
  workstreamNameFor: WorkstreamNameLookup
): Promise<void> {
  const { agent } = args
  if (!isTuiAgent(agent)) {
    throw new Error(`Unsupported orchestrator agent: ${agent}`)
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
  // a host-initiated launch has no calling client; the orchestrator's tab must not take focus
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
    throw new Error('The orchestrator needs a chat session, but the agent launched as a terminal.')
  }
  await nameOrchestratorChat(await workstreamNameFor(args.homeWorkspaceKey), args.sessionId)
}

/** Continues the provider conversation of a dead orchestrator as a new chat in the home folder. */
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
  // a host-initiated create has no calling client; the orchestrator's tab must not take focus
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
  await nameOrchestratorChat(await workstreamNameFor(args.homeWorkspaceKey), args.sessionId)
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
    fetchTracker: async (tracker) => {
      try {
        if (tracker.provider === 'jira') {
          const issue = await runtime.jiraGetIssue(tracker.key.trim())
          return issue ? { description: issue.description } : null
        }
        if (tracker.provider === 'linear') {
          const issue = await runtime.linearGetIssue(tracker.key.trim())
          return issue ? { description: issue.description } : null
        }
        return {}
      } catch (error) {
        if (error instanceof Error && NOT_FOUND_MESSAGE.test(error.message)) {
          return null
        }
        throw error
      }
    },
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
        workstreamId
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
  supervision.start({
    service,
    ports,
    resumeOrchestrator: (args) => resumeOrchestratorInProcess(runtime, args, workstreamNameFor)
  })
  return service
}
