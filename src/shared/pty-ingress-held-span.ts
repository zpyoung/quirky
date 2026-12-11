import type { PtyIngressSourceSpan } from './pty-startup-ingress-contract'

export class PtyIngressHeldSpan {
  private pending: PtyIngressSourceSpan | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly holdMs: number,
    private readonly release: () => void
  ) {}

  get span(): PtyIngressSourceSpan | null {
    return this.pending
  }

  hold(span: PtyIngressSourceSpan): void {
    this.pending = span
    if (this.timer === null) {
      this.timer = setTimeout(this.release, this.holdMs)
      this.timer.unref?.()
    }
  }

  take(): PtyIngressSourceSpan | null {
    const span = this.pending
    this.pending = null
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    return span
  }
}
