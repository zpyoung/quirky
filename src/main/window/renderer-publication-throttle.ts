export type RendererPublicationThrottleTarget = {
  isDestroyed?: () => boolean
  isFocused?: () => boolean
  setBackgroundThrottling: (allowed: boolean) => void
  capturePage: (
    rect: { x: number; y: number; width: number; height: number },
    opts: { stayHidden: boolean }
  ) => Promise<unknown>
}

// Why: an empty rect sets no capture-size hint, which could resize a hidden view (DCHECKed for stayHidden).
const REHIDE_CAPTURE_RECT = { x: 0, y: 0, width: 0, height: 0 }

export class RendererPublicationThrottle {
  private readonly leasesByTarget = new Map<RendererPublicationThrottleTarget, number>()
  private readonly pendingRestores = new Map<
    RendererPublicationThrottleTarget,
    ReturnType<typeof setTimeout>
  >()

  private readonly observers = new Map<
    RendererPublicationThrottleTarget,
    Set<(leased: boolean) => void>
  >()

  isLeased(target: RendererPublicationThrottleTarget): boolean {
    return this.leasesByTarget.has(target)
  }

  /** Tells an owner when the target's first lease starts and its last one ends. */
  observe(
    target: RendererPublicationThrottleTarget,
    onChange: (leased: boolean) => void
  ): () => void {
    const observers = this.observers.get(target) ?? new Set()
    observers.add(onChange)
    this.observers.set(target, observers)
    return () => {
      observers.delete(onChange)
      if (observers.size === 0 && this.observers.get(target) === observers) {
        this.observers.delete(target)
      }
    }
  }

  private notify(target: RendererPublicationThrottleTarget, leased: boolean): void {
    for (const onChange of this.observers.get(target) ?? []) {
      onChange(leased)
    }
  }

  acquire(target: RendererPublicationThrottleTarget): () => void {
    const pendingRestore = this.pendingRestores.get(target)
    if (pendingRestore !== undefined) {
      clearTimeout(pendingRestore)
      this.pendingRestores.delete(target)
    }
    const leaseCount = this.leasesByTarget.get(target) ?? 0
    if (leaseCount === 0) {
      target.setBackgroundThrottling(false)
      this.notify(target, true)
    }
    this.leasesByTarget.set(target, leaseCount + 1)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      const remaining = (this.leasesByTarget.get(target) ?? 1) - 1
      if (remaining > 0) {
        this.leasesByTarget.set(target, remaining)
        return
      }
      this.leasesByTarget.delete(target)
      this.notify(target, false)
      // Debugger detach drains promise callbacks inside native destruction, before isDestroyed flips.
      const restore = setTimeout(() => {
        this.pendingRestores.delete(target)
        try {
          if (target.isDestroyed?.() === true) {
            return
          }
          target.setBackgroundThrottling(true)
          // Why: isFocused needs the (embedder's) window to be key, which a cover takes, so a focused target has no swallowed hide.
          if (target.isFocused?.() !== true) {
            // Why: re-throttling never replays a hide swallowed while leased; a stayHidden capture's completion does.
            target.capturePage(REHIDE_CAPTURE_RECT, { stayHidden: true }).catch(() => {})
          }
        } catch {
          // Native calls can also throw synchronously when the renderer is unavailable.
        }
      }, 0)
      this.pendingRestores.set(target, restore)
    }
  }
}

// Why: one instance per process, or two owners of the same window would re-throttle it under each other's lease.
export const rendererPublicationThrottle = new RendererPublicationThrottle()
