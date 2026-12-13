// Which chat of a Mercury profile has a turn Quirky dispatched and that hasn't ended. The gateway
// names no session on an MCP call, so the bridge acts for a call only when exactly one such chat
// exists on the calling profile; anything else is refused, never guessed.

export type MercuryTurnCaller =
  | { state: 'one'; sessionId: string }
  | { state: 'none' }
  | { state: 'many' }

export class MercuryToolTurns {
  private readonly open = new Map<string, Map<string, Set<string>>>()

  begin(profileKey: string, sessionId: string, turnId: string): void {
    let sessions = this.open.get(profileKey)
    if (sessions === undefined) {
      sessions = new Map()
      this.open.set(profileKey, sessions)
    }
    let turns = sessions.get(sessionId)
    if (turns === undefined) {
      turns = new Set()
      sessions.set(sessionId, turns)
    }
    turns.add(turnId)
  }

  end(profileKey: string, sessionId: string, turnId: string): void {
    const sessions = this.open.get(profileKey)
    const turns = sessions?.get(sessionId)
    turns?.delete(turnId)
    if (turns?.size === 0) {
      sessions?.delete(sessionId)
    }
    if (sessions?.size === 0) {
      this.open.delete(profileKey)
    }
  }

  /** A chat that detached or closed: none of its turns can call for it any more. */
  endSession(sessionId: string): void {
    for (const [profileKey, sessions] of this.open) {
      sessions.delete(sessionId)
      if (sessions.size === 0) {
        this.open.delete(profileKey)
      }
    }
  }

  caller(profileKey: string): MercuryTurnCaller {
    const sessions = [...(this.open.get(profileKey)?.keys() ?? [])]
    const [only] = sessions
    if (only === undefined) {
      return { state: 'none' }
    }
    return sessions.length === 1 ? { state: 'one', sessionId: only } : { state: 'many' }
  }
}
