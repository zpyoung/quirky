import type { NativeChatToolTiming } from '../../shared/native-chat-tool-identity'

/**
 * Remembers when the host first saw each live tool call start, so the first terminal event can
 * close the interval. Keys must be journal item keys scoped to their producer: provider call IDs
 * repeat across agents and turns. A terminal event for a call never seen starting gets no timing,
 * so history imports, crash recovery and terminal-only events never invent an endpoint.
 */
export class ToolCallTimingRecorder {
  private readonly starts = new Map<string, number>()

  constructor(private readonly maxOpenCalls = 2048) {}

  /** The first live sighting fixes the start; a repeat keeps it. */
  started(key: string, at: number): NativeChatToolTiming {
    const known = this.starts.get(key)
    if (known !== undefined) {
      return { startedAt: known }
    }
    if (this.starts.size >= this.maxOpenCalls) {
      const oldest = this.starts.keys().next().value
      if (oldest !== undefined) {
        this.starts.delete(oldest)
      }
    }
    this.starts.set(key, at)
    return { startedAt: at }
  }

  /** The closed interval when this host saw the start, else undefined. */
  completed(key: string, at: number): NativeChatToolTiming | undefined {
    const startedAt = this.starts.get(key)
    if (startedAt === undefined) {
      return undefined
    }
    this.starts.delete(key)
    return { startedAt, completedAt: Math.max(at, startedAt) }
  }

  /** Forgets a call that ended without a terminal event the host can time. */
  forget(key: string): void {
    this.starts.delete(key)
  }

  clear(): void {
    this.starts.clear()
  }
}
