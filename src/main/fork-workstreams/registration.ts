import { randomUUID } from 'node:crypto'
import { getBranchPrefixIssue } from '../../shared/branch-prefix'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../shared/execution-host'
import type { AgentLaunchIntent } from '../../shared/agent-launch-intent'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import { normalizeRepoIdentity } from '../../shared/fork-workstreams/workstream-branch-allocation'
import { RUNTIME_CAPABILITIES } from '../../shared/protocol-version'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { isTuiAgent } from '../../shared/tui-agent-config'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace-scope'
import { executeAgentLaunch } from '../agent-launch/agent-launch-executor'
import { gitExecFileAsync } from '../git/runner'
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
import type { RpcContext } from '../runtime/rpc/core'
import { agentLaunchSurfaceFactory } from '../runtime/rpc/methods/agent-launch-surfaces'
import { agentLaunchWorkspaceFactory } from '../runtime/rpc/methods/agent-launch-worktree-creation'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree,
  structuredAgentSessionCreateIntentFingerprint
} from '../runtime/rpc/methods/structured-agent-session-create'
import { structuredCallerFor } from '../runtime/rpc/methods/structured-agent-session-gate'
import { resolveUncommittedStructuredCreate } from '../runtime/rpc/methods/structured-agent-session-precommit-refusal'
import { bindWorkstreamService } from '../runtime/rpc/methods/fork-workstreams/workstreams'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import {
  createLocalAttachDestination,
  createProviderAttachDestination,
  type AttachFileDestination
} from './workstream-attach-file'
import { createLocalMemberEvidenceReader } from './workstream-close'
import { createWorkstreamSupervision } from './supervisor-registration'
import { forwardWorkstreamChanges } from './workstream-ipc-forward'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import type { OrchestratorRuntime } from './workstream-supervisor'
import { WorkstreamStore, workstreamDirectoryForDataFile } from './workstream-store'

const WORKSTREAMS_GROUP_NAME = 'Workstreams'
const NOT_FOUND_MESSAGE = /not[ _]?found|404|does not exist/i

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

async function readOriginUrl(repoPath: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['remote', 'get-url', 'origin'], { cwd: repoPath })
    return stdout.trim() || null
  } catch {
    return null
  }
}

async function launchOrchestratorInProcess(
  runtime: QuirkyRuntimeService,
  args: Parameters<WorkstreamPorts['launchOrchestrator']>[0]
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
}

/** Continues the provider conversation of a dead orchestrator as a new chat in the home folder. */
async function resumeOrchestratorInProcess(
  runtime: QuirkyRuntimeService,
  args: Parameters<OrchestratorRuntime['resume']>[0]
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

/** Where a worker's workspace is written: this machine, or an SSH target through its provider. */
async function attachDestinationFor(
  runtime: QuirkyRuntimeService,
  member: Parameters<WorkstreamPorts['attachDestination']>[0]
): Promise<AttachFileDestination> {
  const host = parseExecutionHostId(member.hostId)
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
      'Files can be attached only to workspaces on this machine or an SSH target.'
    )
  }
  return createProviderAttachDestination(root, provider)
}

function createWorkstreamPorts(
  runtime: QuirkyRuntimeService,
  store: Store,
  rollup: NonNullable<WorkstreamPorts['rollup']>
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
    launchOrchestrator: (args) => launchOrchestratorInProcess(runtime, args),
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
    memberExists: async (member) => {
      const scope = parseWorkspaceKey(member.workspaceKey)
      if (scope?.type === 'folder') {
        return runtime.listFolderWorkspaces().some((entry) => entry.id === scope.folderWorkspaceId)
      }
      if (member.hostId !== LOCAL_EXECUTION_HOST_ID) {
        return true
      }
      try {
        await runtime.showManagedWorktree(selectorFor(member.workspaceKey))
        return true
      } catch (error) {
        return !(error instanceof Error && error.message === 'selector_not_found')
      }
    },
    repoIdentity: async ({ hostId, repoId }) => {
      const repo = hostId === LOCAL_EXECUTION_HOST_ID ? await runtime.showRepo(repoId) : null
      const remoteUrl = repo ? await readOriginUrl(repo.path) : null
      return normalizeRepoIdentity({ remoteUrl, repoId, hostId })
    },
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
    }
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
  const ports = createWorkstreamPorts(runtime, store, supervision.rollup)
  const service = new WorkstreamService({
    store: new WorkstreamStore(workstreamDirectoryForDataFile(store.getDataFile())),
    ports
  })
  bindWorkstreamService(runtime, service)
  setWorkstreamWorkerHooks(service.workerHooks())
  forwardWorkstreamChanges(service, {
    ...(isServeMode ? {} : { send: sendToTrustedUIRenderer }),
    notifyRemoteClients: () => runtime.notifyReposChangedForRemoteClients()
  })
  supervision.start({
    service,
    ports,
    resumeOrchestrator: (args) => resumeOrchestratorInProcess(runtime, args)
  })
  return service
}
