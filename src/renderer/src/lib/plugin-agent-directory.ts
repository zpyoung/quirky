import { useSyncExternalStore } from 'react'
import { notePluginAgentPermissionDriver } from '../../../shared/agent-chat-permission-mode'
import type { AgentSessionRegisteredAgent } from '../../../shared/agent-session-registered-agents'
import { setPluginAgentNameResolver } from '../../../shared/agent-type-label'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { isPluginAgentId, pluginAgentHarnessId } from '../../../shared/plugins/plugin-agent-id'
import { PLUGIN_AGENT_DRIVERS } from '../../../shared/plugins/plugin-agent-manifest'

/**
 * What each host last listed about its plugin agents. Names and drivers are also stored per host, so
 * a chat stays named, and shows the right permission mode, after its plugin is turned off or removed
 * and before a host answers. Built-in agents are not here: every build knows them.
 */

export type PluginAgentPresentation = { name: string; iconUrl?: string }

const NAMES_STORAGE_KEY = 'quirky:pluginAgentNames:v1'
const DRIVERS_STORAGE_KEY = 'quirky:pluginAgentDrivers:v2'
const listed = new Map<string, ReadonlyMap<string, AgentSessionRegisteredAgent>>()
const listeners = new Set<() => void>()
let version = 0
const parsed = new Map<string, { raw: string; entries: ReadonlyMap<string, string> }>()

function hostAgentKey(executionHostId: string, agent: string): string {
  return `${executionHostId}\u0000${agent}`
}

function storedEntries(storageKey: string): ReadonlyMap<string, string> {
  const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(storageKey)
  if (raw === null) {
    return new Map()
  }
  const held = parsed.get(storageKey)
  if (held?.raw === raw) {
    return held.entries
  }
  const entries = new Map<string, string>()
  try {
    const stored: unknown = JSON.parse(raw)
    for (const [key, value] of Object.entries(stored ?? {})) {
      if (typeof value === 'string') {
        entries.set(key, value)
      }
    }
  } catch {
    console.warn('[native-chat] could not read the stored plugin agents')
  }
  parsed.set(storageKey, { raw, entries })
  return entries
}

function storeEntries(storageKey: string, updates: readonly (readonly [string, string])[]): void {
  const known = storedEntries(storageKey)
  if (
    typeof localStorage === 'undefined' ||
    updates.every(([key, value]) => known.get(key) === value)
  ) {
    return
  }
  try {
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries([...known, ...updates])))
  } catch {
    console.warn('[native-chat] could not store the plugin agents')
  }
}

// A driver decides which permission modes a chat may show, so it is noted as soon as a row is read
// and kept: a reload must not offer a mode the driver can't honor while the host has yet to answer.
function noteDrivers(executionHostId: string, rows: readonly AgentSessionRegisteredAgent[]): void {
  const drivers = rows.flatMap((row) => {
    // A driver newer than this build is dropped from the row; Full access only is what is left of it.
    const driver =
      row.driver === 'pi-durable' || !row.fullAccessOnly ? row.driver : ('pi-rpc' as const)
    return driver ? [[row.agent, driver] as const] : []
  })
  drivers.forEach(([agent, driver]) =>
    notePluginAgentPermissionDriver(agent, driver, executionHostId)
  )
  storeEntries(
    DRIVERS_STORAGE_KEY,
    drivers.map(([agent, driver]) => [hostAgentKey(executionHostId, agent), driver] as const)
  )
}

function restoreDrivers(): void {
  for (const [key, driver] of storedEntries(DRIVERS_STORAGE_KEY)) {
    const [executionHostId, agent] = key.split('\u0000')
    const known = PLUGIN_AGENT_DRIVERS.find((candidate) => candidate === driver)
    if (agent && known) {
      notePluginAgentPermissionDriver(agent, known, executionHostId)
    }
  }
}

function publish(): void {
  version += 1
  listeners.forEach((listener) => listener())
}

/** Replaces what one host is known to list. */
export function recordHostPluginAgents(
  executionHostId: string,
  agents: readonly AgentSessionRegisteredAgent[]
): void {
  const rows = agents.filter((row) => isPluginAgentId(row.agent))
  if (rows.length === 0 && !listed.has(executionHostId)) {
    return
  }
  listed.set(executionHostId, new Map(rows.map((row) => [row.agent, row])))
  noteDrivers(executionHostId, rows)
  storeEntries(
    NAMES_STORAGE_KEY,
    rows.flatMap((row) =>
      row.displayName ? [[hostAgentKey(executionHostId, row.agent), row.displayName] as const] : []
    )
  )
  publish()
}

export function forgetHostPluginAgents(executionHostId: string): void {
  if (listed.delete(executionHostId)) {
    publish()
  }
}

function listedRow(
  agent: string,
  executionHostId: string | undefined
): AgentSessionRegisteredAgent | undefined {
  if (executionHostId !== undefined) {
    return listed.get(executionHostId)?.get(agent)
  }
  const local = listed.get(LOCAL_EXECUTION_HOST_ID)?.get(agent)
  return local ?? [...listed.values()].find((rows) => rows.has(agent))?.get(agent)
}

function storedName(agent: string, executionHostId: string | undefined): string | undefined {
  const names = storedEntries(NAMES_STORAGE_KEY)
  const here = names.get(hostAgentKey(executionHostId ?? LOCAL_EXECUTION_HOST_ID, agent))
  if (here !== undefined || executionHostId !== undefined) {
    return here
  }
  return [...names].find(([key]) => key.endsWith(`\u0000${agent}`))?.[1]
}

/**
 * A plugin agent's name and icon on a host: what the host lists, else the stored name, else the id's
 * readable part. Without a host, this computer's answer is preferred over another's.
 */
export function pluginAgentPresentation(
  agent: string,
  executionHostId?: string
): PluginAgentPresentation {
  const row = listedRow(agent, executionHostId)
  const name = row?.displayName ?? storedName(agent, executionHostId) ?? pluginAgentHarnessId(agent)
  return { name, ...(row?.icon ? { iconUrl: row.icon } : {}) }
}

export function subscribePluginAgentDirectory(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const directoryVersion = (): number => version

/** Re-renders the caller when a plugin agent's name or icon may have changed. */
export function usePluginAgentDirectoryVersion(): number {
  return useSyncExternalStore(subscribePluginAgentDirectory, directoryVersion, directoryVersion)
}

export function resetPluginAgentDirectoryForTests(): void {
  listed.clear()
  publish()
}

setPluginAgentNameResolver((agent) => pluginAgentPresentation(agent).name)
restoreDrivers()
