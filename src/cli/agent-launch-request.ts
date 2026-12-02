/**
 * How the CLI starts an agent: through `agent.launch`, the host's one launch point that the desktop
 * and phone use too. An agent starts in a terminal; `--agent chat [--engine <agent>]` starts a chat,
 * and `--agent <agent> --surface chat` is the same chat spelled by its engine. The receipt says
 * which ran and why.
 */

import { randomUUID } from 'node:crypto'
import type { AgentLaunchPrompt, AgentLaunchResult } from '../shared/agent-launch-intent'
import { AGENT_LAUNCH_SURFACES, type AgentLaunchSurface } from '../shared/agent-launch-surface'
import {
  checkAgentLaunchModelPreferences,
  type AgentLaunchModelPreferenceCheck
} from '../shared/agent-launch-model-preferences'
import { CHAT_PROVIDER_ID, isChatProviderAgent, type ChatProviderId } from '../shared/chat-provider'
import { isStructuredAgentSessionIdFor } from '../shared/structured-agent-session-create'
import { AGENT_LAUNCH_CHAT_PROVIDER_RUNTIME_CAPABILITY } from '../shared/agent-session-runtime-capabilities'
import {
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '../shared/agent-launch-runtime-capability'
import { createStructuredAgentSessionOperationId } from '../shared/structured-agent-session-mutation'
import { parseAgentSessionOperationTimestamp } from '../shared/agent-session-host-authority'
import type { RuntimeStatus } from '../shared/runtime-types'
import type { TuiAgent } from '../shared/tui-agent'
import { isTuiAgent, TUI_AGENT_CONFIG } from '../shared/tui-agent-config'
import {
  getOptionalStringFlag,
  getRequiredStringFlag,
  getRequiredStringFlagAllowingEmpty,
  rejectValuelessFlag
} from './flags'
import { RuntimeClientError, type RuntimeClient, type RuntimeRpcSuccess } from './runtime-client'
import { withCliAgentLaunchRecovery } from './agent-launch-recovery'
import { formatCliChatLabel } from './chat-engine-label'

type Flags = Map<string, string | boolean>

/** `create` is the `worktree.create` request the CLI already builds; the host strips agent fields. */
export type CliAgentLaunchTarget =
  | { kind: 'existing'; worktree: string }
  | { kind: 'create-worktree'; create: Record<string, unknown> }

/** What `--agent` named: the chat provider, or a terminal-capable agent. */
export type CliAgentChoice = { kind: 'chat' } | { kind: 'agent'; agent: TuiAgent }

export type CliAgentLaunch = {
  agent: TuiAgent | ChatProviderId
  /** The agent that runs a chat; set only with `agent: 'chat'`. */
  engine?: TuiAgent
  prompt?: AgentLaunchPrompt
  sessionOptions?: Record<string, string>
  operationId?: string
  surface?: AgentLaunchSurface
}

function readSurfaceFlag(flags: Flags): AgentLaunchSurface | undefined {
  if (!flags.has('surface')) {
    return undefined
  }
  const surface = getRequiredStringFlag(flags, 'surface')
  const known = AGENT_LAUNCH_SURFACES.find((candidate) => candidate === surface)
  if (!known) {
    throw new RuntimeClientError('invalid_argument', '--surface must be one of: chat, terminal')
  }
  return known
}

export function parseCliAgent(value: string): CliAgentChoice {
  if (isChatProviderAgent(value)) {
    return { kind: 'chat' }
  }
  return { kind: 'agent', agent: parseCliTuiAgent(value) }
}

function parseCliTuiAgent(value: string): TuiAgent {
  if (!isTuiAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `Unknown TUI agent "${value}"`)
  }
  return value
}

function readEngineFlag(flags: Flags, choice: CliAgentChoice): TuiAgent | undefined {
  if (!flags.has('engine')) {
    return undefined
  }
  if (choice.kind !== 'chat') {
    throw new RuntimeClientError('invalid_argument', '--engine requires --agent chat')
  }
  return parseCliTuiAgent(getRequiredStringFlag(flags, 'engine'))
}

/** A chat with no `--engine` runs on the engine its host picks, so only the shape of the pair is
 *  checked here. */
function checkUnresolvedEngineModelPreferences(
  model: string | undefined,
  effort: string | undefined
): AgentLaunchModelPreferenceCheck {
  if (effort && !model) {
    return { refusal: { code: 'invalid_argument', message: '--effort requires --model.' } }
  }
  return { preferences: model ? { model, ...(effort ? { effort } : {}) } : undefined }
}

/** The agent, prompt, model and effort a CLI start asks for; refuses a model or effort the launch
 *  could not apply, by the same rule as `orchestration worker-start`. */
export function readCliAgentLaunch(
  flags: Flags,
  choice: CliAgentChoice,
  target: { createsWorktree: boolean }
): CliAgentLaunch {
  const engine = readEngineFlag(flags, choice)
  const surface = readSurfaceFlag(flags)
  if (choice.kind === 'chat' && surface === 'terminal') {
    throw new RuntimeClientError('invalid_argument', '--surface terminal cannot start a chat')
  }
  const modelAgent = choice.kind === 'chat' ? engine : choice.agent
  const model = getOptionalStringFlag(flags, 'model')
  const effort = getOptionalStringFlag(flags, 'effort')
  const checked = modelAgent
    ? checkAgentLaunchModelPreferences({
        agent: modelAgent,
        model,
        effort,
        createsWorktree: target.createsWorktree,
        // The execution host verifies an OpenCode model itself before it starts one.
        openCodeModelLaunchSupported: true
      })
    : checkUnresolvedEngineModelPreferences(model, effort)
  if ('refusal' in checked) {
    throw new RuntimeClientError(checked.refusal.code, checked.refusal.message)
  }
  const prompt = flags.get('prompt')
  rejectValuelessFlag(prompt, 'prompt')
  const operationId = flags.has('retry-launch')
    ? getRequiredStringFlagAllowingEmpty(flags, 'retry-launch')
    : undefined
  if (operationId !== undefined && parseAgentSessionOperationTimestamp(operationId) === null) {
    throw new RuntimeClientError('invalid_argument', 'Malformed --retry-launch operation ID')
  }
  return {
    agent: choice.kind === 'chat' ? CHAT_PROVIDER_ID : choice.agent,
    ...(engine ? { engine } : {}),
    ...(surface && choice.kind === 'agent' ? { surface } : {}),
    ...(operationId ? { operationId } : {}),
    // A blank prompt is no prompt: the agent starts with nothing sent.
    ...(typeof prompt === 'string' && prompt.trim()
      ? { prompt: { text: prompt, delivery: 'submit' as const } }
      : {}),
    ...(checked.preferences ? { sessionOptions: { ...checked.preferences } } : {})
  }
}

export function hasLaunchModelFlags(flags: Flags): boolean {
  return flags.has('model') || flags.has('effort')
}

// An older host strips `surface` and follows its own setting, so an explicit pick never reaches it.
export const SURFACE_UNSUPPORTED_MESSAGE =
  'This Quirky host cannot start an agent as a chat or a terminal on request. Update Quirky on the execution host, or omit --surface.'

export const CHAT_NEEDS_ENGINE_MESSAGE = 'This host needs --engine to start a chat.'

export const CHAT_UNSUPPORTED_MESSAGE =
  'This Quirky host cannot start a chat from the CLI. Update Quirky on the execution host.'

/** The agent fields the host reads: the provider form on a host that knows it, else the engine
 *  form that every host with `surface` understands. */
function launchAgentWireFields(
  launch: CliAgentLaunch,
  capabilities: readonly string[]
): { agent: string; engine?: string; surface?: AgentLaunchSurface } {
  const { agent, engine, surface } = launch
  if (agent !== CHAT_PROVIDER_ID) {
    if (surface && !capabilities.includes(AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY)) {
      throw new RuntimeClientError('incompatible_runtime', SURFACE_UNSUPPORTED_MESSAGE)
    }
    return { agent, ...(surface ? { surface } : {}) }
  }
  if (capabilities.includes(AGENT_LAUNCH_CHAT_PROVIDER_RUNTIME_CAPABILITY)) {
    return { agent, ...(engine ? { engine } : {}) }
  }
  if (!engine) {
    throw new RuntimeClientError('incompatible_runtime', CHAT_NEEDS_ENGINE_MESSAGE)
  }
  if (!capabilities.includes(AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('incompatible_runtime', CHAT_UNSUPPORTED_MESSAGE)
  }
  return { agent: engine, surface: 'chat' }
}

export async function getAgentLaunchCapabilities(
  client: RuntimeClient
): Promise<readonly string[] | null> {
  const status = await client.call<RuntimeStatus>('status.get')
  const capabilities = status.result.capabilities ?? []
  return capabilities.includes(AGENT_LAUNCH_RUNTIME_CAPABILITY) ? capabilities : null
}

export async function callAgentLaunch(
  client: RuntimeClient,
  launch: CliAgentLaunch,
  request: { target: CliAgentLaunchTarget; presentation?: 'focused' | 'background' },
  capabilities: readonly string[],
  rawArgs?: readonly string[]
): Promise<RuntimeRpcSuccess<AgentLaunchResult & { operationId?: string }>> {
  const replaySupported = capabilities.includes(AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY)
  if (launch.operationId && !replaySupported) {
    throw new RuntimeClientError(
      'agent_session_operation_unknown',
      'This host cannot replay the earlier launch. Return to the original execution host; do not retry without --retry-launch.'
    )
  }
  if (launch.prompt && !capabilities.includes(AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky host cannot safely carry launch prompts. Update Quirky on the execution host.'
    )
  }
  const agentFields = launchAgentWireFields(launch, capabilities)
  if (!capabilities.includes(AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky host cannot honor CLI launch focus or background behavior. Update Quirky on the execution host.'
    )
  }
  const operationId = replaySupported
    ? (launch.operationId ?? createStructuredAgentSessionOperationId(randomUUID))
    : undefined
  const params = {
    ...request,
    ...agentFields,
    ...(launch.prompt ? { prompt: launch.prompt } : {}),
    ...(launch.sessionOptions ? { sessionOptions: launch.sessionOptions } : {}),
    ...(operationId ? { operationId } : {}),
    launchSource: 'cli'
  }
  const result = await withCliAgentLaunchRecovery(
    client.call<AgentLaunchResult>(operationId ? 'agent.launchReplay' : 'agent.launch', params),
    { operationId, replayed: launch.operationId !== undefined, rawArgs, params }
  )
  return { ...result, result: { ...result.result, ...(operationId ? { operationId } : {}) } }
}

/** The engine a chat runs on, read from the provider-prefixed session id the host minted. */
function engineOfChatSession(sessionId: string): string | undefined {
  return Object.keys(TUI_AGENT_CONFIG).find((agent) =>
    isStructuredAgentSessionIdFor(agent, sessionId)
  )
}

export function formatAgentLaunch(result: AgentLaunchResult & { operationId?: string }): string {
  const { outcome, receipt } = result
  return [
    `agent: ${
      outcome.kind === 'structured'
        ? formatCliChatLabel(engineOfChatSession(outcome.sessionId))
        : 'terminal'
    }`,
    `handle: ${outcome.handle}`,
    ...(outcome.kind === 'structured' ? [`sessionId: ${outcome.sessionId}`] : []),
    `worktreeId: ${result.worktreeId}`,
    ...(result.operationId ? [`operationId: ${result.operationId}`] : []),
    `why: ${receipt.detail}`,
    ...(result.prompt ? [`prompt: ${result.prompt.outcome}`] : []),
    ...(result.warning ? [`warning: ${result.warning}`] : [])
  ].join('\n')
}
