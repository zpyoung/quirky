export const RECONNECT_NOTICE_DELAY_MS = 5_000
const MIN_VISIBLE_MS = 2_000
const FLAP_WINDOW_MS = 1_000

export type CalmReconnectMode = 'healthy' | 'recovering' | 'action'

export type CalmReconnectNotice = {
  readonly startedAt: number
  readonly shownAt: number | null
  readonly healthyAt: number | null
  readonly wakeAt: number | null
}

export function advanceCalmReconnectNotice(
  notice: CalmReconnectNotice | null,
  mode: CalmReconnectMode,
  now: number
): CalmReconnectNotice | null {
  if (mode === 'healthy') {
    if (!notice) {
      return null
    }
    const healthyAt = notice.healthyAt ?? now
    const doneAt = Math.max(
      healthyAt + FLAP_WINDOW_MS,
      notice.shownAt === null ? 0 : notice.shownAt + MIN_VISIBLE_MS
    )
    return now >= doneAt ? null : { ...notice, healthyAt, wakeAt: doneAt }
  }
  // A timer can fire late (background tabs, phone suspended). Do not carry a completed outage.
  const expired = notice?.healthyAt != null && notice.wakeAt !== null && now >= notice.wakeAt
  const current = expired ? null : notice
  const startedAt = current?.startedAt ?? now
  const revealAt = startedAt + RECONNECT_NOTICE_DELAY_MS
  const shownAt = current?.shownAt ?? (mode === 'action' || now >= revealAt ? now : null)
  if (current && current.healthyAt === null && shownAt === current.shownAt) {
    return current
  }
  return { startedAt, shownAt, healthyAt: null, wakeAt: shownAt === null ? revealAt : null }
}

export class CalmReconnectClock {
  private notice: CalmReconnectNotice | null = null
  private mode: CalmReconnectMode = 'healthy'
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): CalmReconnectNotice | null => this.notice

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1 && this.timer === undefined && this.notice?.wakeAt != null) {
      this.schedule(this.notice.wakeAt, Date.now())
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        clearTimeout(this.timer)
        this.timer = undefined
      }
    }
  }

  readonly setMode = (mode: CalmReconnectMode): void => {
    this.mode = mode
    this.tick()
  }

  private tick(): void {
    clearTimeout(this.timer)
    const now = Date.now()
    const next = advanceCalmReconnectNotice(this.notice, this.mode, now)
    if (next !== this.notice) {
      this.notice = next
      this.listeners.forEach((listener) => listener())
    }
    this.schedule(next?.wakeAt, now)
  }

  private schedule(wakeAt: number | null | undefined, now: number): void {
    this.timer =
      this.listeners.size > 0 && wakeAt != null
        ? setTimeout(() => this.tick(), Math.max(0, wakeAt - now))
        : undefined
  }
}
