// The release each agent's CLI last reported on this host, as the probes launches already run saw
// it. A record of what was seen, never a reason to probe: an agent nothing probed yet has none.

const observed = new Map<string, string>()

export function noteObservedAgentCliVersion(agent: string, version: string): void {
  observed.set(agent, version)
}

/** The version `agent` last reported here; null until a launch probe has seen one. */
export function observedAgentCliVersion(agent: string): string | null {
  return observed.get(agent) ?? null
}
