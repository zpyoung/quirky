export type BrowserTypingStep = { text: string } | { key: string }

export class BrowserPageInputQueue {
  private tail: Promise<boolean> | null = null
  private retired = false
  private readonly focusListeners = new Set<() => void>()

  activate(): void {
    this.retired = false
  }

  retire(): void {
    this.retired = true
  }

  onFocusMove(listener: () => void): () => void {
    this.focusListeners.add(listener)
    return () => this.focusListeners.delete(listener)
  }

  enqueue(send: () => Promise<boolean>, movesFocus = false): Promise<boolean> {
    if (movesFocus) {
      for (const listener of this.focusListeners) {
        listener()
      }
    }
    const deliver = async (valid: boolean) => {
      if (this.retired || (!valid && !movesFocus)) {
        return false
      }
      return await send()
    }
    const operation = (this.tail ? this.tail.then(deliver) : deliver(true)).catch(() => false)
    this.tail = operation
    void operation.then(() => {
      if (this.tail === operation) {
        this.tail = null
      }
    })
    return operation
  }
}
