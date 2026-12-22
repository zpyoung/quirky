import {
  PREFLIGHT_OTHER_RUNTIME_REFUSAL_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  WORKSPACE_ON_OTHER_RUNTIME
} from '../../../src/shared/protocol-version'
import type { AgentSessionRegisteredAgent } from '../../../src/shared/agent-session-registered-agents'
import { newTabSettingsRead } from '../transport/settings-read-operations'
import {
  type MobileRuntimeRepoSummary,
  newTabRepoListRead,
  preflightDetectAgentsRead,
  preflightDetectRemoteAgentsRead,
  preflightRefreshAgentsRead
} from './mobile-session-read-operations'
import { registeredAgentsRead } from './mobile-registered-agents-operations'
import { isMobileMethodUnavailableError } from '../transport/mobile-method-unavailable'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { isFloatingWorkspaceWorktreeId } from './floating-workspace'
import { getRepoIdFromMobileWorktreeId } from './mobile-session-route-helpers'
import {
  buildMobileNewTabAgentOptions,
  buildMobileNewTabOptions,
  type MobileNewTabAgentOption,
  type MobileNewTabAgentSettings,
  type MobileNewTabOption
} from './mobile-new-tab-agent-options'

const WORKSPACE_ON_OTHER_RUNTIME_MESSAGE =
  'This workspace runs on another Quirky server. Pair that server directly to see its agents.'

/** The paired host does not own this workspace, so its agents are unverifiable from here. */
export class MobileWorkspaceOnOtherRuntimeError extends Error {
  constructor() {
    super(WORKSPACE_ON_OTHER_RUNTIME_MESSAGE)
    this.name = 'MobileWorkspaceOnOtherRuntimeError'
  }
}

/** What a launch in this workspace can choose from: the host's settings, the agents detected on
 *  the workspace's execution host, and the workspace's repo (absent for the floating workspace). */
export type MobileAgentLaunchContext = {
  settings: unknown
  detectedAgents: unknown[]
  repo: MobileRuntimeRepoSummary | null
}

export function hostRefusesOtherRuntimeWorkspace(
  hostCapabilities: readonly string[] | null | undefined
): boolean {
  return hostCapabilities?.includes(PREFLIGHT_OTHER_RUNTIME_REFUSAL_RUNTIME_CAPABILITY) === true
}

type MobileAgentLaunchContextArgs = {
  client: RpcClient
  worktreeId: string
  /** Whether the host refuses, rather than answers for, a workspace another runtime owns. */
  hostRefusesOtherRuntime?: boolean
  /** History already resolved this folder workspace on the recording host, with no SSH hop. */
  localFolderWorkspace?: boolean
  /** What the host advertised; one listing its registered agents is asked which can chat. */
  hostCapabilities?: readonly string[] | null
  /** Re-reads the host's login-shell PATH before probing, as desktop's refresh does. */
  refresh?: boolean
}

export async function loadMobileAgentLaunchContext(
  args: MobileAgentLaunchContextArgs
): Promise<MobileAgentLaunchContext> {
  const { client, worktreeId } = args
  // Started before the settings read, not inside the array: the detection request goes on the wire
  // first, and the recorded sender order is what says so.
  const detectedAgentsRequest = loadDetectedAgents(client, worktreeId, args)
  const [settingsResponse, detectedAgents] = await Promise.all([
    newTabSettingsRead.request(client),
    detectedAgentsRequest
  ])
  const readSettings = newTabSettingsRead.interpret(settingsResponse)
  // Interpreted after the group, not inside it: whichever peer failed first must not decide the
  // error the sheet shows, and main raised the detection refusal only once settings had settled.
  const detected = interpretDetectedAgents(detectedAgents)
  return { settings: readSettings(), detectedAgents: detected, repo: detectedAgents.repo }
}

/** The agent options and the detection they came from, which a later opening can reuse. */
export type MobileNewTabAgentInventory = Pick<MobileAgentLaunchContext, 'detectedAgents'> & {
  options: MobileNewTabAgentOption[]
}

export async function loadMobileNewTabAgentOptions(
  args: MobileAgentLaunchContextArgs
): Promise<MobileNewTabAgentInventory> {
  const context = await loadMobileAgentLaunchContext(args)
  return {
    options: buildMobileNewTabAgentOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
      context.settings as MobileNewTabAgentSettings | undefined,
      context.detectedAgents
    ),
    detectedAgents: context.detectedAgents
  }
}

/** The "+" menu's entries and the detection they came from, which a later opening can reuse. */
export type MobileNewTabInventory = Pick<MobileAgentLaunchContext, 'detectedAgents'> & {
  options: MobileNewTabOption[]
  ssh: boolean
}

/** The "+" menu's entries: Chat first, then the agents that open terminals. */
export async function loadMobileNewTabOptions(
  args: MobileAgentLaunchContextArgs & { settled?: MobileNewTabInventory | null }
): Promise<MobileNewTabInventory> {
  // Why settings every time: desktop reads them live, while a settled detection stands until refreshed.
  if (args.settled) {
    const reply = await newTabSettingsRead.request(args.client)
    return newTabInventory(
      newTabSettingsRead.interpret(reply)(),
      args.settled.detectedAgents,
      args.settled.ssh,
      args
    )
  }
  const context = await loadMobileAgentLaunchContext(args)
  return newTabInventory(
    context.settings,
    context.detectedAgents,
    Boolean(context.repo?.connectionId?.trim()),
    args
  )
}

async function newTabInventory(
  settings: unknown,
  detectedAgents: unknown[],
  ssh: boolean,
  args: Pick<MobileAgentLaunchContextArgs, 'client' | 'hostCapabilities'>
): Promise<MobileNewTabInventory> {
  const registeredAgents = ssh
    ? null
    : await loadRegisteredAgents(args.client, args.hostCapabilities)
  return {
    options: buildMobileNewTabOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
      settings as MobileNewTabAgentSettings | undefined,
      detectedAgents,
      { ssh, registeredAgents }
    ),
    detectedAgents,
    ssh
  }
}

/** The agents the host registered, or null when it can't say: then the built-in engines stand. */
async function loadRegisteredAgents(
  client: RpcClient,
  hostCapabilities: readonly string[] | null | undefined
): Promise<AgentSessionRegisteredAgent[] | null> {
  if (!hostCapabilities?.includes(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY)) {
    return null
  }
  try {
    const verdict = registeredAgentsRead.interpret(await registeredAgentsRead.request(client))
    return verdict.accepted ? verdict.value : null
  } catch {
    return null
  }
}

/** The reply and the operation that reads it: two methods detect agents and each reads its own. */
type DetectedAgentsReply = {
  reply: RpcResponse
  interpret: (reply: RpcResponse) => unknown[]
  repo: MobileRuntimeRepoSummary | null
}

async function loadDetectedAgents(
  client: RpcClient,
  worktreeId: string,
  host: Pick<
    MobileAgentLaunchContextArgs,
    'hostRefusesOtherRuntime' | 'refresh' | 'localFolderWorkspace'
  >
): Promise<DetectedAgentsReply> {
  // Local folder workspaces and the floating workspace have no Git repo to resolve.
  if (host.localFolderWorkspace || isFloatingWorkspaceWorktreeId(worktreeId)) {
    return { ...(await probeHostAgents(client, undefined, host.refresh)), repo: null }
  }
  const repoResponse = await newTabRepoListRead.request(client)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
  const repos = (newTabRepoListRead.interpret(repoResponse) as MobileRuntimeRepoSummary[]) ?? []
  const repoId = getRepoIdFromMobileWorktreeId(worktreeId)
  const repo = repos.find((candidate) => candidate.id === repoId)
  if (!repo) {
    throw new Error('worktree_repo_not_found')
  }
  // A prefix test, not parseExecutionHostId: importing execution-host here splits a web bundle chunk.
  const runtimeOwned = repos
    .filter((candidate) => candidate.id === repoId)
    .map((candidate) => candidate.executionHostId?.startsWith('runtime:') === true)
  if (runtimeOwned.includes(true)) {
    // Why: rows on several hosts can share a repo id, and then only a host that refuses another
    // runtime's workspace may decide; the first row's connection could name this host's SSH target.
    if (!host.hostRefusesOtherRuntime || !runtimeOwned.includes(false)) {
      throw new MobileWorkspaceOnOtherRuntimeError()
    }
    return { ...(await probeHostAgents(client, { worktreeId }, host.refresh)), repo }
  }
  const connectionId = repo.connectionId?.trim() || null
  return connectionId
    ? {
        reply: await preflightDetectRemoteAgentsRead.request(client, { connectionId }),
        interpret: preflightDetectRemoteAgentsRead.interpret,
        repo
      }
    : {
        // Why the workspace: the host resolves its project runtime (a WSL distro on Windows). An
        // older host discards the params and answers with its own default, as it always has.
        ...(await probeHostAgents(client, { worktreeId }, host.refresh)),
        repo
      }
}

/** Desktop's `refreshRuntimeDetectedAgents` call: refresh, and detect only where the host lacks it. */
async function probeHostAgents(
  client: RpcClient,
  params: { worktreeId: string } | undefined,
  refresh: boolean | undefined
): Promise<Omit<DetectedAgentsReply, 'repo'>> {
  if (refresh) {
    const reply = await (params
      ? preflightRefreshAgentsRead.request(client, params)
      : preflightRefreshAgentsRead.request(client))
    // Why only this refusal: retrying a disconnect or a host failure doubles the work for nothing.
    if (reply.ok || !isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
      return { reply, interpret: preflightRefreshAgentsRead.interpret }
    }
  }
  return {
    reply: await (params
      ? preflightDetectAgentsRead.request(client, params)
      : preflightDetectAgentsRead.request(client)),
    interpret: preflightDetectAgentsRead.interpret
  }
}

function interpretDetectedAgents(detected: DetectedAgentsReply): unknown[] {
  try {
    return detected.interpret(detected.reply)
  } catch (error) {
    // A host with the refusal answers it for a workspace another runtime owns.
    if (error instanceof Error && error.message === WORKSPACE_ON_OTHER_RUNTIME) {
      throw new MobileWorkspaceOnOtherRuntimeError()
    }
    throw error
  }
}
