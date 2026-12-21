import { isAgentSessionHandleProvider } from '../../../src/shared/agent-session-provider-handle'
import { resolveNewChatEngine } from '../../../src/shared/chat-provider'
import type { AgentSessionRegisteredAgent } from '../../../src/shared/agent-session-registered-agents'
import { isPluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { structuredChatEngineCapability } from '../../../src/shared/structured-agent-session-surface-capabilities'
import type { TuiAgent } from '../../../src/shared/tui-agent'
import {
  AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY,
  normalizeAgentLaunchDefault
} from '../../../src/shared/agent-launch-picker-defaults'
import type { AgentLaunchOptionSelection } from '../../../src/shared/fork-automation-launch-settings/agent-launch-overrides'
import {
  filterEnabledMobileTuiAgents,
  isMobileTuiAgent,
  MOBILE_TUI_AGENT_AUTO_PICK_ORDER,
  MOBILE_TUI_AGENT_LABELS
} from '../tasks/mobile-tui-agents'
import { hostReadsAgentLaunchSurface } from '../tasks/agent-launch-request'

export function hostCanPickTerminalLaunchOptions(caps: readonly string[] | null | undefined) {
  return (
    hostReadsAgentLaunchSurface(caps) &&
    caps?.includes(AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY) === true
  )
}

export type MobileNewTabAgentSettings = {
  defaultTuiAgent?: TuiAgent | 'blank' | null
  disabledTuiAgents?: unknown
  newChatEngine?: unknown
  defaultAgentOpensChat?: unknown
  nativeChatProviders?: unknown
  agentLaunchDefaults?: Partial<Record<TuiAgent, unknown>>
}

export type MobileNewTabAgentOption = {
  agent: TuiAgent
  label: string
  launchDefault?: AgentLaunchOptionSelection
  ssh?: true
}

/** The one Chat entry of the New tab list: the engine and model a new chat starts on, or why none can. */
export type MobileNewTabChatOption = {
  kind: 'chat'
  label: 'Chat'
  /** The engines a chat can run on here, the start engine first; the composer's picker lists them.
   *  A built-in engine is a `TuiAgent`; a plugin's agent is its own id. */
  engines: readonly string[]
  engine: string | null
  /** The engines that are plugin agents, with the names the host gave them. */
  pluginAgents?: readonly { agent: string; name: string }[]
  /** Plugin agents the host's Chat engines setting hides, should the host list them later. */
  switchedOffPluginAgents?: readonly string[]
  model?: string
  unavailable?: 'no-engine' | 'ssh'
  opensByDefault?: true
}

export type MobileNewTabOption =
  | MobileNewTabChatOption
  | ({ kind: 'agent' } & MobileNewTabAgentOption)

function readNewChatEngineSetting(value: unknown): { agent: string; model?: string } | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const agent = 'agent' in value ? value.agent : undefined
  const model = 'model' in value ? value.model : undefined
  if (typeof agent !== 'string' || agent === '') {
    return undefined
  }
  return typeof model === 'string' && model !== '' ? { agent, model } : { agent }
}

/** The host's Chat engines choices; an engine set to false is not offered in Chat. */
export function readNativeChatProviders(value: unknown): Partial<Record<string, boolean>> {
  const providers: Partial<Record<string, boolean>> = {}
  if (typeof value !== 'object' || value === null) {
    return providers
  }
  for (const [agent, enabled] of Object.entries(value)) {
    if (typeof enabled === 'boolean') {
      providers[agent] = enabled
    }
  }
  return providers
}

/**
 * The engines the phone offers a chat on: the enabled detected agents it can open a chat for, as
 * the New tab list orders them, then the plugin agents the host listed, which have no CLI to
 * detect. A host that listed its registered agents decides which of them can chat. Without that
 * list only Claude, Codex and the engine the owner chose are offered, because the phone cannot
 * tell which others can.
 */
export function mobileNewTabChatEngines(
  settings: MobileNewTabAgentSettings | null | undefined,
  detectedAgentIds: Iterable<unknown>,
  registeredAgents?: readonly AgentSessionRegisteredAgent[] | null
): string[] {
  const registeredAgentIds = registeredAgents?.map((row) => row.agent)
  const preferred = readNewChatEngineSetting(settings?.newChatEngine)?.agent
  const switchedOff = readNativeChatProviders(settings?.nativeChatProviders)
  const detected = orderMobileNewTabAgents(
    settings?.defaultTuiAgent,
    detectedAgentIds,
    settings?.disabledTuiAgents
  ).filter((agent) =>
    registeredAgentIds
      ? registeredAgentIds.includes(agent)
      : isAgentSessionHandleProvider(agent) ||
        (agent === preferred && !structuredChatEngineCapability(agent))
  )
  return [...detected, ...(registeredAgentIds ?? []).filter(isPluginAgentId)].filter(
    (agent) => switchedOff[agent] !== false
  )
}

/** What the host said beyond the settings: `ssh` marks a workspace on an SSH host, where a chat
 *  can't run, and `registeredAgents` is the agents the host registered, when it listed them. */
export type MobileNewTabHostFacts = {
  ssh?: boolean
  registeredAgents?: readonly AgentSessionRegisteredAgent[] | null
}

/** Chat as the first New tab entry. */
export function buildMobileNewTabChatOption(
  settings: MobileNewTabAgentSettings | null | undefined,
  detectedAgentIds: Iterable<unknown> | null,
  options: MobileNewTabHostFacts = {}
): MobileNewTabChatOption | null {
  if (!detectedAgentIds) {
    return null
  }
  const engines = options.ssh
    ? []
    : mobileNewTabChatEngines(settings, detectedAgentIds, options.registeredAgents)
  const resolved = resolveNewChatEngine({
    settings: {
      newChatEngine: readNewChatEngineSetting(settings?.newChatEngine),
      nativeChatProviders: readNativeChatProviders(settings?.nativeChatProviders)
    },
    available: engines
  })
  const engine = engines.find((candidate) => candidate === resolved.engine)
  if (engine === undefined) {
    return {
      kind: 'chat',
      label: 'Chat',
      engines,
      engine: null,
      unavailable: options.ssh ? 'ssh' : 'no-engine'
    }
  }
  const switchedOffPluginAgents = Object.entries(
    readNativeChatProviders(settings?.nativeChatProviders)
  ).flatMap(([agent, enabled]) => (enabled === false && isPluginAgentId(agent) ? [agent] : []))
  const pluginAgents = engines.filter(isPluginAgentId).map((agent) => ({
    agent,
    name: options.registeredAgents?.find((row) => row.agent === agent)?.displayName ?? agent
  }))
  return {
    kind: 'chat',
    label: 'Chat',
    engines: [engine, ...engines.filter((candidate) => candidate !== engine)],
    engine,
    ...(pluginAgents.length > 0 ? { pluginAgents } : {}),
    ...(switchedOffPluginAgents.length > 0 ? { switchedOffPluginAgents } : {}),
    ...(settings?.defaultAgentOpensChat === true ? { opensByDefault: true as const } : {}),
    ...('model' in resolved && resolved.model ? { model: resolved.model } : {})
  }
}

export function orderMobileNewTabAgents(
  defaultAgent: TuiAgent | 'blank' | null | undefined,
  detectedAgents: Iterable<unknown>,
  disabledAgents?: unknown
): TuiAgent[] {
  const detected = new Set([...detectedAgents].filter(isMobileTuiAgent))
  const enabledDetected = filterEnabledMobileTuiAgents(
    MOBILE_TUI_AGENT_AUTO_PICK_ORDER,
    disabledAgents
  ).filter((agent) => detected.has(agent))

  if (defaultAgent && defaultAgent !== 'blank' && enabledDetected.includes(defaultAgent)) {
    return [defaultAgent, ...enabledDetected.filter((agent) => agent !== defaultAgent)]
  }
  return enabledDetected
}

export function buildMobileNewTabAgentOptions(
  settings: MobileNewTabAgentSettings | null | undefined,
  detectedAgentIds: Iterable<unknown> | null
): MobileNewTabAgentOption[] {
  if (!detectedAgentIds) {
    return []
  }
  return orderMobileNewTabAgents(
    settings?.defaultTuiAgent,
    detectedAgentIds,
    settings?.disabledTuiAgents
  ).map((agent) => {
    const launchDefault = normalizeAgentLaunchDefault(settings?.agentLaunchDefaults?.[agent])
    return {
      agent,
      label: MOBILE_TUI_AGENT_LABELS[agent],
      ...(launchDefault ? { launchDefault } : {})
    }
  })
}

/** Chat first, then the agents that open terminals. */
export function buildMobileNewTabOptions(
  settings: MobileNewTabAgentSettings | null | undefined,
  detectedAgentIds: Iterable<unknown> | null,
  options: MobileNewTabHostFacts = {}
): MobileNewTabOption[] {
  const chat = buildMobileNewTabChatOption(settings, detectedAgentIds, options)
  if (!chat) {
    return []
  }
  const agents = buildMobileNewTabAgentOptions(settings, detectedAgentIds)
  return [
    chat,
    ...agents.map((agent) => ({
      kind: 'agent' as const,
      ...agent,
      ...(options.ssh ? { ssh: true as const } : {})
    }))
  ]
}

/** The engines an open new-chat screen offers as the host's list changes: the built-in ones it
 *  opened with, the plugin agents listed now, and the selected one even once it is gone. */
export function openChatEngines(
  start: MobileNewTabChatOption,
  listed: ReadonlyMap<string, unknown> | null | undefined,
  selected: string | null
): readonly string[] {
  if (!listed) {
    return start.engines
  }
  const kept = start.engines.filter(
    (agent) => agent === selected || !isPluginAgentId(agent) || listed.has(agent)
  )
  const gained = [...listed.keys()].filter(
    (agent) =>
      isPluginAgentId(agent) &&
      !start.engines.includes(agent) &&
      !start.switchedOffPluginAgents?.includes(agent)
  )
  const engines = [...kept, ...gained]
  return selected && !engines.includes(selected) ? [...engines, selected] : engines
}
