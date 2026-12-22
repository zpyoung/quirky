// The structured agents this runtime drives, each with the adapter that runs it. The runtime
// roster adds and removes plugin agents here while the host runs.
//
// The one place a definition is looked up: the router routes with it and every host reader asks it
// what an agent declares. A declaration the agent's adapter could not honour is refused here, so a
// declared capability always has the adapter method behind it.

import type { AgentSessionCapabilities } from '../../../shared/agent-session-capabilities'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { StructuredAgentDefinition } from './structured-agent-definition'
import type { StructuredAgentSessionAdapter } from './structured-agent-session-adapter'

/** One structured agent this runtime drives: its definition, and the adapter that runs it. */
export type StructuredAgentRegistration = {
  definition: StructuredAgentDefinition
  adapter: StructuredAgentSessionAdapter
}

type AdapterMethod = keyof StructuredAgentSessionAdapter

/** The adapter methods each declared capability needs. A rewind is either the provider's own,
 *  observed on recovery, or a fork the agent's next launch makes. */
function requiredAdapterMethods(
  capabilities: AgentSessionCapabilities,
  adapter: StructuredAgentSessionAdapter
): AdapterMethod[] {
  return [
    ...(capabilities.compact ? (['compact'] as const) : []),
    ...(capabilities.rewind && !adapter.forkForRewind ? (['rewind', 'recoverRewind'] as const) : [])
  ]
}

export class StructuredAgentRegistry {
  private readonly byAgent = new Map<string, StructuredAgentRegistration>()
  private readonly listeners = new Set<() => void>()

  constructor(registrations: readonly StructuredAgentRegistration[]) {
    for (const registration of registrations) {
      this.add(registration)
    }
  }

  add(registration: StructuredAgentRegistration): void {
    const { agent, capabilities } = registration.definition
    if (this.byAgent.has(agent)) {
      throw new Error(`structured agent ${agent} is registered twice`)
    }
    const missing = requiredAdapterMethods(capabilities, registration.adapter).find(
      (method) => !registration.adapter[method]
    )
    if (missing) {
      throw new Error(
        `structured agent ${agent} declares a capability its adapter has no ${missing} for`
      )
    }
    this.byAgent.set(agent, registration)
    this.listeners.forEach((listener) => listener())
  }

  remove(agent: string): void {
    if (this.byAgent.delete(agent)) {
      this.listeners.forEach((listener) => listener())
    }
  }

  /** Fires after each add and remove; returns the release. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** The registration for `agent`; null for an agent this runtime does not drive. */
  registration(agent: string): StructuredAgentRegistration | null {
    return this.byAgent.get(agent) ?? null
  }

  registrations(): readonly StructuredAgentRegistration[] {
    return [...this.byAgent.values()]
  }

  definition(agent: string): StructuredAgentDefinition | null {
    return this.byAgent.get(agent)?.definition ?? null
  }

  definitions(): readonly StructuredAgentDefinition[] {
    return this.registrations().map((registration) => registration.definition)
  }

  /** What `agent` declares; a live session may narrow it (see `rewindSupport`), never widen it. */
  capabilities(agent: string): AgentSessionCapabilities | null {
    return this.definition(agent)?.capabilities ?? null
  }

  supportsPortableRewind(record: AgentSessionRecord): boolean {
    const registration = this.registration(record.provider)
    return (
      registration?.definition.capabilities.rewind === false &&
      registration.adapter.supportsCreate?.(record.location, record.provider) === true
    )
  }
}
