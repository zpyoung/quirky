// What the `ownership` module of a Pi chat asks Quirky. The Ownership plugin keeps the owners, their
// rules and their decisions; Quirky says what really changed and holds what needs a decision.

/** `text` is written for the agent. `refused` did nothing. */
type OwnershipAnswer = { status: 'ok' | 'refused'; text: string }

/** What the agent hasn't been told yet. Say `revision` back as `told` once it has. */
export type OwnershipNews = {
  text: string | null
  revision: string
  /** Whether more may come without another edit, such as an owner's answer. */
  watching: boolean
}

export type OwnershipMessages = {
  requests: {
    available: {
      params: Record<never, never>
      result:
        | { status: 'ready' }
        | {
            status: 'unavailable'
            reason: 'no-provider' | 'not-enabled' | 'not-granted' | 'outdated' | 'no-workspace'
          }
    }
    /** Resolves the owners of a plan and asks those it needs, all at once. */
    plan: {
      params: {
        title: string
        changes: { paths: string[]; behavior: string | null; newMechanism: string | null }[]
      }
      result: OwnershipAnswer
    }
    status: { params: Record<never, never>; result: OwnershipAnswer }
    /** Asks the owner. After an objection, or with owners off, a person. */
    ask: { params: { domain: string; context: string | null }; result: OwnershipAnswer }
    /** Leaves the domain's files to specialists whose edits the agent accepts. */
    exclusive: { params: { domain: string }; result: OwnershipAnswer }
    target: { params: { path: string; told: string | null }; result: OwnershipNews }
    news: { params: { told: string | null }; result: OwnershipNews }
  }
  events: Record<never, never>
  commands: Record<never, never>
}
