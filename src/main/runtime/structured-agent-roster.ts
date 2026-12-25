// The structured agents this host runs: the built-in catalog, plus the plugin agents that join and
// leave while Quirky runs. Host code asks here, never the static catalog.

import { isPluginAgentId, pluginAgentHarnessId } from '../../shared/plugins/plugin-agent-id'
import type { PluginAgentDriver } from '../../shared/plugins/plugin-agent-manifest'
import type { StructuredAgentSessionHistory } from '../native-chat/structured-agent-cli-conversations'
import { PI_SESSION_HISTORY } from '../pi/pi-session-history'
import { STRUCTURED_AGENT_RUNTIME_METADATA } from './structured-agent-runtime-metadata'
import type {
  StructuredAgentRuntimeMetadata,
  StructuredAgentRuntimeRegistration
} from './structured-agent-runtime-registration-types'

/** A plugin agent with chats or an approval row here that this host does not run. */
export type AbsentStructuredAgent = {
  agent: string
  displayName: string
  driver: PluginAgentDriver
  /** Keeps a terminal from resuming the conversation its stored chats own. */
  sessionHistory: StructuredAgentSessionHistory
  reason: 'plugin-off' | 'approval-needed'
}

export type StructuredAgentRoster = {
  metadata(): readonly StructuredAgentRuntimeMetadata[]
  registrations(): readonly StructuredAgentRuntimeRegistration[]
  find(agent: string): StructuredAgentRuntimeRegistration | null
  absent(agent: string): AbsentStructuredAgent | null
  add(registration: StructuredAgentRuntimeRegistration): void
  remove(agent: string): Promise<void>
  subscribe(listener: () => void): () => void
}

/** The installed session host's side of a change to the roster. */
export type StructuredAgentRosterHost = {
  /** Builds the agent's adapter and enters it in the host's registry; throws the registry's
   *  refusal and leaves nothing behind. */
  mount(registration: StructuredAgentRuntimeRegistration): void
  /** Stops the agent's chats, closes its adapter, then drops it from the registry. */
  unmount(agent: string): Promise<void>
  /** The agents this host keeps chats of. */
  storedAgents(): readonly string[]
  /** The driver that wrote this host's stored chats of `agent`; null when it keeps none. */
  storedDriver(agent: string): PluginAgentDriver | null
}

export type HostStructuredAgentRoster = StructuredAgentRoster & {
  /** Rises with each agent added or removed, and each change to what one declares to clients. */
  revision(): number
  /** Tells subscribers that an added agent's name, icon or approval changed. */
  noteChanged(): void
  /** Replaces the declared agents that wait for approval. */
  noteUnapproved(agents: readonly AbsentStructuredAgent[]): void
  /** Every plugin agent this host knows of or keeps chats of, and does not run. */
  absentAgents(): readonly AbsentStructuredAgent[]
  /** Mounts every agent on `host`, and each one added until the returned release. */
  attach(host: StructuredAgentRosterHost): () => void
}

/** Session history of a plugin agent. A `pi-rpc` one shares Pi's session files and rows. */
export function pluginAgentSessionHistory(
  driver: PluginAgentDriver,
  binaryNames: () => readonly string[]
): StructuredAgentSessionHistory {
  if (driver !== 'pi-rpc') {
    return {
      rowAgents: [],
      rowSessionId: (link) => link.handle.nativeId,
      parseResumeArgs: () => null
    }
  }
  return {
    ...PI_SESSION_HISTORY,
    rowAgents: ['pi'],
    get binaryNames() {
      return binaryNames()
    }
  }
}

function hasAdapterFactory(
  metadata: StructuredAgentRuntimeMetadata
): metadata is StructuredAgentRuntimeRegistration {
  return 'createAdapter' in metadata
}

function isBuiltin(agent: string): boolean {
  return STRUCTURED_AGENT_RUNTIME_METADATA.some(({ definition }) => definition.agent === agent)
}

function rosterSignature(metadata: readonly StructuredAgentRuntimeMetadata[]): string {
  return JSON.stringify(
    metadata.map(({ definition, presentation }) => [
      definition.agent,
      definition.capabilities,
      presentation?.driver,
      presentation?.displayName,
      presentation?.icon,
      presentation?.plugin
    ])
  )
}

export function createStructuredAgentRoster(): HostStructuredAgentRoster {
  const added = new Map<string, StructuredAgentRuntimeRegistration>()
  const gone = new Map<string, AbsentStructuredAgent>()
  const removals = new Map<string, Promise<void>>()
  const listeners = new Set<() => void>()
  let host: StructuredAgentRosterHost | null = null
  let revision = 0
  let signature: string | null = null

  const metadata = (): readonly StructuredAgentRuntimeMetadata[] => [
    ...STRUCTURED_AGENT_RUNTIME_METADATA,
    ...added.values()
  ]
  const registrations = () => metadata().filter(hasAdapterFactory)
  // Counted at the change itself: a reader may not look between a removal and an identical add.
  const raiseRevision = (): void => {
    revision += 1
    signature = rosterSignature(metadata())
  }
  const absent = (agent: string): AbsentStructuredAgent | null => {
    if (metadata().some(({ definition }) => definition.agent === agent)) {
      return null
    }
    const known = gone.get(agent)
    const driver = !known && isPluginAgentId(agent) ? host?.storedDriver(agent) : null
    if (!driver) {
      return known ?? null
    }
    return {
      agent,
      displayName: pluginAgentHarnessId(agent),
      driver,
      sessionHistory: pluginAgentSessionHistory(driver, () => []),
      reason: 'plugin-off'
    }
  }
  const storedPluginAgents = () => host?.storedAgents().filter(isPluginAgentId) ?? []
  const notify = (): void => {
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[structured-agent-roster] a roster listener threw', error)
      }
    }
  }

  return {
    metadata,
    registrations,
    find: (agent) => registrations().find(({ definition }) => definition.agent === agent) ?? null,
    absent,
    absentAgents: () =>
      [...new Set([...gone.keys(), ...storedPluginAgents()])].flatMap(
        (agent) => absent(agent) ?? []
      ),
    add(registration) {
      const { agent } = registration.definition
      if (isBuiltin(agent)) {
        throw new Error('structured_agent_builtin')
      }
      if (added.has(agent)) {
        throw new Error(`structured agent ${agent} is registered twice`)
      }
      host?.mount(registration)
      added.set(agent, registration)
      gone.delete(agent)
      raiseRevision()
      notify()
    },
    remove(agent) {
      if (isBuiltin(agent)) {
        return Promise.reject(new Error('structured_agent_builtin'))
      }
      const running = removals.get(agent)
      const registration = added.get(agent)
      if (running || !registration) {
        return running ?? Promise.resolve()
      }
      const removal = (async () => {
        await host?.unmount(agent)
        added.delete(agent)
        const { presentation, sessionHistory } = registration
        if (presentation) {
          gone.set(agent, {
            agent,
            displayName: presentation.displayName,
            driver: presentation.driver,
            // A copy: the live history reads an approval that no longer exists.
            sessionHistory: { ...sessionHistory },
            reason: 'plugin-off'
          })
        }
        raiseRevision()
        notify()
      })().finally(() => removals.delete(agent))
      removals.set(agent, removal)
      return removal
    },
    noteUnapproved(agents) {
      const waiting = agents.filter(({ agent }) => !added.has(agent) && !isBuiltin(agent))
      const before = JSON.stringify([...gone.values()])
      for (const [agent, entry] of gone) {
        if (entry.reason === 'approval-needed') {
          gone.set(agent, { ...entry, reason: 'plugin-off' })
        }
      }
      for (const entry of waiting) {
        gone.set(entry.agent, entry)
      }
      if (JSON.stringify([...gone.values()]) !== before) {
        notify()
      }
    },
    noteChanged() {
      // No signature means no agent was ever added, so none can have changed.
      if (signature !== null && rosterSignature(metadata()) !== signature) {
        raiseRevision()
      }
      notify()
    },
    revision: () => revision,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    attach(next) {
      host = next
      const release = () => {
        if (host === next) {
          host = null
        }
      }
      for (const registration of registrations()) {
        const { agent } = registration.definition
        try {
          next.mount(registration)
        } catch (error) {
          if (!added.delete(agent)) {
            release()
            throw error
          }
          raiseRevision()
          // A plugin's broken declaration must not cost every other agent its chats.
          console.warn(`[structured-agent-roster] ${agent} could not join the host`, error)
        }
      }
      // Its stored chats may name agents that nothing runs, which only a host can tell.
      if (storedPluginAgents().length > 0) {
        notify()
      }
      return release
    }
  }
}

/** This process's roster. */
export const structuredAgentRoster = createStructuredAgentRoster()

/** What `agent` declares on this host, without building its adapter; null when it is not run. */
export function structuredAgentRosterMetadata(
  agent: string
): StructuredAgentRuntimeMetadata | null {
  return (
    structuredAgentRoster.metadata().find(({ definition }) => definition.agent === agent) ?? null
  )
}

/** How `agent`'s chats own their conversations, whether or not the agent is still run. */
export function structuredAgentSessionHistory(agent: string): StructuredAgentSessionHistory | null {
  return (
    structuredAgentRosterMetadata(agent)?.sessionHistory ??
    structuredAgentRoster.absent(agent)?.sessionHistory ??
    null
  )
}

/** The driver of a plugin agent; null for a built-in or unknown agent. */
export function structuredAgentDriver(agent: string): PluginAgentDriver | null {
  return (
    structuredAgentRosterMetadata(agent)?.presentation?.driver ??
    structuredAgentRoster.absent(agent)?.driver ??
    null
  )
}

/** A plugin agent's own name; null for a built-in, whose name every build knows. */
export function structuredAgentDisplayName(agent: string): string | null {
  return (
    structuredAgentRosterMetadata(agent)?.presentation?.displayName ??
    structuredAgentRoster.absent(agent)?.displayName ??
    null
  )
}
