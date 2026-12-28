/**
 * How the CLI starts an agent: through `agent.launch`, the host's one launch point that the desktop
 * and phone use too. An agent starts in a terminal; `--agent chat [--engine <agent>]` starts a chat,
 * and `--agent <agent> --surface chat` is the same chat spelled by its engine. The receipt says
 * which ran and why. Quirky's own Pi-Bolt plugin (`--agent pi-bolt`, or its registered id) is a
 * direct agent like any other, but it only ever runs as a chat: it rides the chat wire below and
 * never falls back to a terminal.
 */

import { randomUUID } from 'node:crypto'
import type { AgentLaunchPrompt, AgentLaunchResult } from '../shared/agent-launch-intent'
import { AGENT_LAUNCH_SURFACES, type AgentLaunchSurface } from '../shared/agent-launch-surface'
import {
  checkAgentLaunchModelPreferences,
  type AgentLaunchModelPreferenceCheck
} from '../shared/agent-launch-model-preferences'
import { CHAT_PROVIDER_ID, isChatProviderAgent, type ChatProviderId } from '../shared/chat-provider'
import { PI_BOLT_AGENT_ID } from '../shared/plugins/pi-bolt-agent-id'
import { PI_THINKING_LEVELS } from '../shared/agent-session-option-catalog-pi'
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

/** What `--agent` named: the chat provider, a terminal-capable agent, or Pi-Bolt, which is
 *  chat-only. Pi-Bolt is never a `TuiAgent`: widening that union would let it reach a terminal. */
export type CliAgentChoice =
  | { kind: 'chat' }
  | { kind: 'agent'; agent: TuiAgent }
  | { kind: 'pi-bolt' }

/** The CLI-facing name of Quirky's canonical Pi-Bolt plugin agent. Its registered id
 *  (`PI_BOLT_AGENT_ID`) names the same agent; no other plugin agent id is accepted here. */
export const PI_BOLT_CLI_AGENT = 'pi-bolt'

export function isPiBoltCliAgent(value: string): boolean {
  return value === PI_BOLT_CLI_AGENT || value === PI_BOLT_AGENT_ID
}

export function isPiBoltLaunch(launch: CliAgentLaunch): boolean {
  return launch.engine === PI_BOLT_AGENT_ID || launch.agent === PI_BOLT_AGENT_ID
}

/** How CLI text names a stored agent id: Pi-Bolt's registered hash reads as `pi-bolt`, the
 *  name every other CLI surface takes for it. Any other id is shown as written. */
export function formatCliAgentId(agentId: string): string {
  return agentId === PI_BOLT_AGENT_ID ? PI_BOLT_CLI_AGENT : agentId
}

export type CliAgentLaunch = {
  agent: TuiAgent | ChatProviderId
  /** The agent that runs a chat; set only with `agent: 'chat'`. Pi-Bolt's name here is its
   *  registered plugin id, which is not a `TuiAgent`. */
  engine?: string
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
  if (isPiBoltCliAgent(value)) {
    return { kind: 'pi-bolt' }
  }
  return { kind: 'agent', agent: parseCliTuiAgent(value) }
}

function parseCliTuiAgent(value: string): TuiAgent {
  if (!isTuiAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `Unknown TUI agent "${value}"`)
  }
  return value
}

/** The agent a chat runs on: a TUI agent, or Pi-Bolt under either of its names. */
type CliEngineAgent = { kind: 'tui'; agent: TuiAgent } | { kind: 'pi-bolt' }

function parseCliEngineAgent(value: string): CliEngineAgent {
  if (isPiBoltCliAgent(value)) {
    return { kind: 'pi-bolt' }
  }
  return { kind: 'tui', agent: parseCliTuiAgent(value) }
}

function readEngineFlag(flags: Flags, choice: CliAgentChoice): CliEngineAgent | undefined {
  if (!flags.has('engine')) {
    return undefined
  }
  if (choice.kind !== 'chat') {
    throw new RuntimeClientError('invalid_argument', '--engine requires --agent chat')
  }
  return parseCliEngineAgent(getRequiredStringFlag(flags, 'engine'))
}

/** Pi-Bolt's model and effort are Pi's: its catalog takes any provider model id and its thinking
 *  levels as effort. The static catalog carries no worker-launch gate for Pi, so the effort list
 *  is the whole local check; the host still validates the pair when it starts the chat. */
function checkPiBoltModelPreferences(
  model: string | undefined,
  effort: string | undefined
): AgentLaunchModelPreferenceCheck {
  if (effort && !model) {
    return { refusal: { code: 'invalid_argument', message: '--effort requires --model.' } }
  }
  if (!model) {
    return { preferences: undefined }
  }
  if (effort && !PI_THINKING_LEVELS.some((level) => level === effort)) {
    return {
      refusal: {
        code: 'invalid_argument',
        message: `Agent ${PI_BOLT_CLI_AGENT} model ${model} does not support effort ${effort}.`
      }
    }
  }
  return { preferences: { model, ...(effort ? { effort } : {}) } }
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
  if (choice.kind === 'pi-bolt' && surface === 'terminal') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--surface terminal cannot start Pi-Bolt. Pi-Bolt runs only as a chat.'
    )
  }
  // Pi-Bolt rides the chat wire with itself as the engine, so every launch path that already
  // refuses a chat it cannot open refuses Pi-Bolt the same way, with no terminal in its place.
  const engineAgent: CliEngineAgent | undefined =
    choice.kind === 'pi-bolt' ? { kind: 'pi-bolt' } : choice.kind === 'chat' ? engine : undefined
  const resolvedEngine =
    engineAgent === undefined
      ? undefined
      : engineAgent.kind === 'pi-bolt'
        ? PI_BOLT_AGENT_ID
        : engineAgent.agent
  const model = getOptionalStringFlag(flags, 'model')
  const effort = getOptionalStringFlag(flags, 'effort')
  const modelPreferences = {
    model,
    effort,
    createsWorktree: target.createsWorktree,
    // The execution host verifies an OpenCode model itself before it starts one.
    openCodeModelLaunchSupported: true
  }
  const checked =
    engineAgent?.kind === 'pi-bolt'
      ? checkPiBoltModelPreferences(model, effort)
      : choice.kind === 'agent'
        ? checkAgentLaunchModelPreferences({ agent: choice.agent, ...modelPreferences })
        : engineAgent?.kind === 'tui'
          ? checkAgentLaunchModelPreferences({ agent: engineAgent.agent, ...modelPreferences })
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
    agent: choice.kind === 'agent' ? choice.agent : CHAT_PROVIDER_ID,
    ...(resolvedEngine ? { engine: resolvedEngine } : {}),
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

export const PI_BOLT_UNSUPPORTED_MESSAGE =
  'This Quirky host cannot start Pi-Bolt as a chat from the CLI. Update Quirky on the execution host.'

export const PI_BOLT_DISABLED_MESSAGE = 'Agent pi-bolt is disabled. Choose an enabled agent.'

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
    throw new RuntimeClientError(
      'incompatible_runtime',
      engine === PI_BOLT_AGENT_ID ? PI_BOLT_UNSUPPORTED_MESSAGE : CHAT_UNSUPPORTED_MESSAGE
    )
  }
  return { agent: engine, surface: 'chat' }
}

/** Refuses a Pi-Bolt launch the user turned off in Settings, before anything is created. The
 *  host projects that state as `piBoltEnabled`, present only when Pi-Bolt is turned off;
 *  `disabledTuiAgents` never names Pi-Bolt. Absent reads as enabled — on a host that projects
 *  the field that is its meaning, and on an older host the capability gate in
 *  `launchAgentWireFields` plus the host's own launch refusal stay fail-closed. A replay
 *  (`--retry-launch`) is exempt: it asks for the outcome of a launch already made. */
async function assertPiBoltLaunchEnabled(client: RuntimeClient): Promise<void> {
  let piBoltEnabled: unknown
  try {
    piBoltEnabled = (
      await client.call<{ settings: { piBoltEnabled?: unknown } }>('settings.getAgentLaunch')
    ).result.settings.piBoltEnabled
  } catch {
    return
  }
  if (piBoltEnabled === false) {
    throw new RuntimeClientError('agent_unconfigured', PI_BOLT_DISABLED_MESSAGE)
  }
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
  if (isPiBoltLaunch(launch) && !launch.operationId) {
    await assertPiBoltLaunchEnabled(client)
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
  if (isStructuredAgentSessionIdFor(PI_BOLT_AGENT_ID, sessionId)) {
    return PI_BOLT_CLI_AGENT
  }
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
