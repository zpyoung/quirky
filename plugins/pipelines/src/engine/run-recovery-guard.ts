const RETRY_AFTER_MS = 30_000

/** Lets one caller at a time act on a run, and spaces out what a person asks for. Kept in memory. */
export class RunRecoveryGuard {
  private readonly held = new Set<string>()
  private readonly triedAt = new Map<string, number>()

  /** Null when another caller is acting on this run. */
  async hold<T>(
    projectKey: string,
    runId: string,
    act: () => Promise<T>
  ): Promise<{ value: T } | null> {
    const key = JSON.stringify([projectKey, runId])
    if (this.held.has(key)) {
      return null
    }
    this.held.add(key)
    try {
      return { value: await act() }
    } finally {
      this.held.delete(key)
    }
  }

  wasJustTried(runId: string, itemId: string, nowMs: number): boolean {
    const at = this.triedAt.get(JSON.stringify([runId, itemId]))
    return at !== undefined && nowMs - at < RETRY_AFTER_MS
  }

  noteTry(runId: string, itemId: string, nowMs: number): void {
    for (const [key, at] of this.triedAt) {
      if (nowMs - at >= RETRY_AFTER_MS) {
        this.triedAt.delete(key)
      }
    }
    this.triedAt.set(JSON.stringify([runId, itemId]), nowMs)
  }
}
