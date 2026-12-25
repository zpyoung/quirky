/** An agent that is open in one of the project's workspaces. Never its prompts or paths. */
export type ProjectActivitySession = {
  id: string
  title: string
  agent: string | null
  workspaceName: string
  /** `unknown` when the host that runs it can't be reached. */
  state: 'active' | 'idle' | 'waiting' | 'unknown'
}

/** Something in the project that waits for the owner. Only the surface that asked can answer it. */
export type ProjectActivityDecision = {
  id: string
  title: string
  /** What asks, in words. */
  from: string
  /** When it started waiting, in epoch milliseconds. */
  since: number
}

/** `total` counts everything there is. Each list holds the first 50. */
export type ProjectActivityContext = {
  sessions(input: {
    projectKey: string
  }): Promise<{ sessions: ProjectActivitySession[]; total: number }>
  /** Oldest first, without the ones already answered. */
  decisions(input: {
    projectKey: string
  }): Promise<{ decisions: ProjectActivityDecision[]; total: number }>
  /** Shows it in the app. Desktop invocations only. `missing` when it ended or was answered. */
  open(input: {
    projectKey: string
    item: { kind: 'session' | 'decision'; id: string }
  }): Promise<{ result: 'opened' | 'missing' | 'unavailable' }>
}
