const REMEMBERED_CALLS = 256
const WAIT_LIMIT_MS = 1000

/** Which tool calls Pi has reported. The bridge can be quicker than Pi's own output, so what a tool
 *  writes in the chat waits for the row of the call it came from. */
export class HarnessToolStarts {
  private readonly started = new Set<string>()
  private readonly waiting = new Map<string, () => void>()

  start(toolCallId: string): void {
    this.started.add(toolCallId)
    for (const oldest of this.started) {
      if (this.started.size <= REMEMBERED_CALLS) {
        break
      }
      this.started.delete(oldest)
    }
    this.waiting.get(toolCallId)?.()
  }

  /** Gives up waiting after a moment: only the order of two rows depends on it. */
  async whenStarted(toolCallId: string): Promise<void> {
    if (this.started.has(toolCallId)) {
      return
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, WAIT_LIMIT_MS)
      timer.unref()
      this.waiting.set(toolCallId, () => {
        clearTimeout(timer)
        resolve()
      })
    })
    this.waiting.delete(toolCallId)
  }
}
