/**
 * The phone's one lookup for a plugin agent's name, icon and driver, given host and agent id: the
 * host's listed row, then what was kept for an agent it no longer lists, then the id's readable
 * part. Built-in agents are never looked up here, so they keep their own names and icons. Every
 * driver seen here also decides which permission modes that agent's chats offer.
 */

import { notePluginAgentPermissionDriver } from '../../../src/shared/agent-chat-permission-mode'
import type { AgentSessionRegisteredAgent } from '../../../src/shared/agent-session-registered-agents'
import { isPluginAgentId, pluginAgentHarnessId } from '../../../src/shared/plugins/plugin-agent-id'
import {
  PLUGIN_AGENT_DRIVERS,
  type PluginAgentDriver
} from '../../../src/shared/plugins/plugin-agent-manifest'
import { tuiAgentDisplayName } from '../../../src/shared/tui-agent-display-names'

/** What outlives an agent leaving the host's list, and the app restarting. */
export type MobileStoredHostAgent = { name: string; driver?: PluginAgentDriver }

type HostAgents = {
  rows: ReadonlyMap<string, AgentSessionRegisteredAgent>
  kept: Map<string, MobileStoredHostAgent>
}

const hosts = new Map<string, HostAgents>()
const listeners = new Set<() => void>()
let version = 0

function hostAgents(hostId: string): HostAgents {
  let host = hosts.get(hostId)
  if (!host) {
    host = { rows: new Map(), kept: new Map() }
    hosts.set(hostId, host)
  }
  return host
}

function changed(): void {
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeMobileHostAgents(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Rises with every change, so a view can tell when to look a name up again. */
export function mobileHostAgentsVersion(): number {
  return version
}

/** Takes a host's whole agent list, which replaces the one before; names are kept. */
export function publishMobileHostAgentRows(
  hostId: string,
  rows: readonly AgentSessionRegisteredAgent[]
): void {
  const host = hostAgents(hostId)
  const plugins = rows.filter((row) => isPluginAgentId(row.agent))
  host.rows = new Map(plugins.map((row) => [row.agent, row]))
  for (const { agent, displayName, driver } of plugins) {
    if (driver) {
      notePluginAgentPermissionDriver(agent, driver, hostId)
    }
    if (displayName) {
      host.kept.set(agent, { name: displayName, ...(driver ? { driver } : {}) })
    }
  }
  changed()
}

/** Adds what was kept from an earlier run; what the host said since wins. */
export function restoreStoredMobileHostAgents(
  hostId: string,
  stored: Readonly<Record<string, unknown>>
): void {
  const host = hostAgents(hostId)
  for (const [agent, entry] of Object.entries(stored)) {
    if (!isPluginAgentId(agent) || host.kept.has(agent) || typeof entry !== 'object' || !entry) {
      continue
    }
    const name = 'name' in entry && typeof entry.name === 'string' ? entry.name : null
    const driver = PLUGIN_AGENT_DRIVERS.find((known) => 'driver' in entry && known === entry.driver)
    if (name !== null) {
      host.kept.set(agent, { name, ...(driver ? { driver } : {}) })
    }
    if (driver) {
      notePluginAgentPermissionDriver(agent, driver, hostId)
    }
  }
  changed()
}

export function storedMobileHostAgents(hostId: string): Record<string, MobileStoredHostAgent> {
  return Object.fromEntries(hosts.get(hostId)?.kept ?? [])
}

/** A name or icon caller with no host asks every one: a plugin agent's id is the same on all. */
function searched(hostId: string | null | undefined): HostAgents[] {
  if (!hostId) {
    return [...hosts.values()]
  }
  const host = hosts.get(hostId)
  return host ? [host] : []
}

export function mobilePluginAgentRow(
  agentId: string,
  hostId?: string | null
): AgentSessionRegisteredAgent | undefined {
  return searched(hostId)
    .map((host) => host.rows.get(agentId))
    .find((row) => row !== undefined)
}

function keptAgent(agentId: string, hostId?: string | null): MobileStoredHostAgent | undefined {
  return searched(hostId)
    .map((host) => host.kept.get(agentId))
    .find((entry) => entry !== undefined)
}

/** A plugin agent's name, or null for any other agent. */
export function mobilePluginAgentName(agentId: string, hostId?: string | null): string | null {
  if (!isPluginAgentId(agentId)) {
    return null
  }
  return (
    mobilePluginAgentRow(agentId, hostId)?.displayName ??
    keptAgent(agentId, hostId)?.name ??
    pluginAgentHarnessId(agentId)
  )
}

/** The driver this host runs a plugin agent on, or null while it has named none. Another host's
 *  answer never stands in, because it decides what a chat is allowed to do. */
export function mobilePluginAgentDriver(
  agentId: string,
  hostId: string | null | undefined
): PluginAgentDriver | null {
  if (!hostId) {
    return null
  }
  return mobilePluginAgentRow(agentId, hostId)?.driver ?? keptAgent(agentId, hostId)?.driver ?? null
}

/** What a sentence calls a chat's agent. */
export function mobileChatAgentName(agentId: string, hostId?: string | null): string {
  return mobilePluginAgentName(agentId, hostId) ?? tuiAgentDisplayName(agentId) ?? agentId
}

/** The icon as an image source React Native can draw, or null: it has no SVG image decoder. */
export function drawableMobileAgentIcon(icon: string | undefined): string | null {
  return icon && /^data:image\/png[;,]/.test(icon) ? icon : null
}

export function forgetMobileHostAgents(): void {
  hosts.clear()
  changed()
}
