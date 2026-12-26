import {
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  type RuntimeCapability
} from '../../../../shared/protocol-version'
import { AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY } from '../../../../shared/agent-session-optional-model-capability'
import { isAgentSessionHandleProvider } from '../../../../shared/agent-session-provider-handle'
import { structuredChatEngineCapability } from '../../../../shared/structured-agent-session-surface-capabilities'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import type { PluginAgentDriver } from '../../../../shared/plugins/plugin-agent-manifest'
import type { RpcContext } from '../core'

export function clientReadsOptionsWithoutModel(
  context: Pick<RpcContext, 'clientCapabilities' | 'clientKind'>
): boolean {
  return (
    context.clientKind === undefined ||
    context.clientCapabilities?.includes(AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY) === true
  )
}

/**
 * One rule for every caller: can this client read structured sessions? The host's own
 * The host's Chat UI setting is not consulted. It is the host user's launch preference,
 * and whether a new agent is a chat is decided by whoever launches it, so a paired client's
 * sessions stay reachable whatever the host's setting says. The negotiated capability is a wire
 * term, asked of remote clients only: in-process callers are the host's own build.
 */
export function supportsStructuredAgentSessions(
  context: Pick<RpcContext, 'clientCapabilities' | 'clientKind'>
): boolean {
  return (
    context.clientKind === undefined ||
    context.clientCapabilities?.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY) === true
  )
}

type PluginAgentDriverSource = (agent: string) => PluginAgentDriver | undefined

let pluginAgentDriver: PluginAgentDriverSource = () => undefined

/** Tells the audience rules which driver a plugin's agent runs on; one it cannot name is held to
 *  Pi RPC's rule, the stricter one. */
export function installPluginAgentDriverSource(source: PluginAgentDriverSource): void {
  pluginAgentDriver = source
}

/** One audience rule for tabs and restart offers. An agent on Pi's dialogs, Pi itself or a plugin's
 *  Pi RPC agent, also needs dialog-shape support. */
export function clientRendersStructuredAgent(
  clientCapabilities: readonly RuntimeCapability[] | undefined,
  agent: string,
  // Renderer generations that render any registered agent may derive the per-engine
  // capabilities from the registered-agents capability (see the callers that pass this);
  // every other audience keeps the explicit per-engine requirement.
  deriveEngineCapabilities: boolean = false
): boolean {
  if (!clientCapabilities?.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)) {
    return false
  }
  if (agent === 'codex') {
    return true
  }
  const usesPiDialogs =
    agent === 'pi' || (isPluginAgentId(agent) && pluginAgentDriver(agent) !== 'acp')
  if (usesPiDialogs && !clientCapabilities.includes(PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY)) {
    return false
  }
  const engineCapability = structuredChatEngineCapability(agent)
  const derivesEngineCapabilities =
    deriveEngineCapabilities &&
    clientCapabilities.includes(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY)
  if (
    engineCapability &&
    !derivesEngineCapabilities &&
    !clientCapabilities.includes(engineCapability)
  ) {
    return false
  }
  return clientCapabilities.includes(
    agent === 'claude'
      ? CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
      : STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
  )
}

/** Whether this client opens an agent's chat from its Session History row. Claude and Codex keep
 *  their shipped rule, any client that reads structured sessions; every other agent needs a client
 *  that renders its chats. */
export function clientOpensStructuredChatFromHistory(
  context: Pick<RpcContext, 'clientCapabilities' | 'clientKind'>,
  agent: string
): boolean {
  return (
    supportsStructuredAgentSessions(context) &&
    (context.clientKind === undefined ||
      isAgentSessionHandleProvider(agent) ||
      clientRendersStructuredAgent(
        context.clientCapabilities,
        agent,
        context.clientKind !== 'mobile'
      ))
  )
}

/** Legacy generic agents keep their audience; newer specialized surfaces opt in. */
export function clientReadsStructuredSessionAgent(
  context: Pick<RpcContext, 'clientCapabilities' | 'clientKind'>,
  agent: string
): boolean {
  return (
    (agent !== 'pi' && !isPluginAgentId(agent) && !structuredChatEngineCapability(agent)) ||
    context.clientKind === undefined ||
    clientRendersStructuredAgent(context.clientCapabilities, agent, context.clientKind !== 'mobile')
  )
}

/** The agents this client reads rows of, among those registered or saved here; undefined when it
 *  reads every one, so an action for it is exactly the unscoped one (one fence for every offer). */
export function structuredAgentsReadBy(
  context: Pick<RpcContext, 'clientCapabilities' | 'clientKind'>,
  agents: readonly string[]
): ((agent: string) => boolean) | undefined {
  if (context.clientKind === undefined) {
    return undefined
  }
  const reads = (agent: string) =>
    clientRendersStructuredAgent(context.clientCapabilities, agent, context.clientKind !== 'mobile')
  return agents.every(reads) ? undefined : reads
}

/**
 * COMPAT(released phones): a remote client that does not pick each launch's mode itself reads
 * `agentSession.createSupport` as "should this launch be a chat", which the host's setting
 * answered and now always answers yes where a chat can run. Remove once the oldest supported phone
 * build launches agents through `agent.launch`.
 */
export function createSupportFollowsHostSetting(
  context: Pick<RpcContext, 'clientCapabilities' | 'clientKind'>
): boolean {
  return (
    context.clientKind !== undefined &&
    context.clientCapabilities?.includes(STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY) !==
      true
  )
}

/** Every agent: the host has no chat setting left to consult, and whether a launch can be a chat
 *  is still the admission checks' answer. */
export function isStructuredNativeChatDefaultFor(_agent: string): boolean {
  return true
}
