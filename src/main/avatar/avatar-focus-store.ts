import { AVATAR_FOCUS_TTL_MS, type AgentTarget } from '../../shared/avatar/avatar-agent-contract'

function targetKey(target: AgentTarget): string {
  switch (target.kind) {
    case 'chat':
      return `chat\u0000${target.sessionId}`
    case 'terminal':
      return `terminal\u0000${target.handle}`
    case 'worker':
      return `worker\u0000${target.runId}\u0000${target.workerId}`
  }
}

type FocusReport = { key: string; at: number }

/**
 * What each connected client says it is looking at, so the avatar doesn't interrupt an agent you
 * are watching. Latest report per connection, in memory only; a report expires after
 * `AVATAR_FOCUS_TTL_MS`, so a client that goes quiet reads as not focused.
 */
export class AvatarFocusStore {
  private readonly reports = new Map<string, FocusReport>()

  /** `null` records that the connection is looking at no agent. */
  report(connectionId: string, target: AgentTarget | null, now: number): void {
    if (target === null) {
      this.reports.delete(connectionId)
      return
    }
    this.reports.set(connectionId, { key: targetKey(target), at: now })
  }

  drop(connectionId: string): void {
    this.reports.delete(connectionId)
  }

  /** Whether any connection reported exactly `target` within the TTL. */
  isFocused(target: AgentTarget, now: number): boolean {
    const key = targetKey(target)
    for (const [connectionId, report] of this.reports) {
      if (now - report.at > AVATAR_FOCUS_TTL_MS) {
        this.reports.delete(connectionId)
      } else if (report.key === key) {
        return true
      }
    }
    return false
  }
}

let hostFocusStore: AvatarFocusStore | null = null

/** The host's one store: `client.reportFocus` writes it and the avatar's presence reads read it. */
export function avatarFocusStore(): AvatarFocusStore {
  hostFocusStore ??= new AvatarFocusStore()
  return hostFocusStore
}
