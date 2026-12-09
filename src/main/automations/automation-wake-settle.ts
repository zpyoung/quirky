import { getSystemAwakeClock, type AwakeClock } from '../awake-clock'
import type { Store } from '../persistence'

/** How long the machine must stay awake after a wake before scheduled runs start. A dark wake
 *  (macOS maintenance or Power Nap) lasts seconds, so a run never starts inside one only to have
 *  its agent frozen mid-start when the machine sleeps again.
 *  Known limits: wakes repeatedly shorter than this defer scheduling until one lasts; a fresh
 *  process has no wake history and starts settled; an App Nap-sized stall counts as a wake. */
export const AUTOMATION_WAKE_SETTLE_MS = 2 * 60_000

/** Whether scheduled automation runs may start now. */
export function automationSystemSettled(clock: AwakeClock = getSystemAwakeClock()): boolean {
  return clock.settled(AUTOMATION_WAKE_SETTLE_MS)
}

/** The longest the gate holds scheduling in one continuous stretch of held passes. A stalled or
 *  napping process can read as freshly woken over and over; past this, passes run until the
 *  clock settles again. A sleep between held passes starts a new stretch. */
export const AUTOMATION_WAKE_HOLD_CAP_MS = 5 * 60_000

/** Holds scheduled runs while unsettled; the next admitted pass credits its capped wait against grace. */
export class AutomationWakeGate {
  /** False while asleep, in a dark wake, or just woken. */
  settled: () => boolean = () => true
  private heldSince: number | null = null
  private holdStreak: { since: number; lastAt: number } | null = null
  private holdCapped = false

  /** Null holds this pass; otherwise the held wait to credit against grace, capped at the settle
   *  wait plus one tick (an overdue tick can beat the resume event), and 0 if nothing was held. */
  admit(store: Pick<Store, 'listAutomations'>, now: number, tickMs: number): number | null {
    // Why: each settled() read keeps the awake clock's heartbeat running. With nothing enabled
    // there is nothing to hold, so the heartbeat can idle out. Limit: the first read after one is
    // enabled has no gap evidence from before it, like a fresh process.
    const unsettled =
      store.listAutomations().some((automation) => automation.enabled) && !this.settled()
    if (!unsettled) {
      this.holdCapped = false
      this.holdStreak = null
    } else if (!this.holdCapped) {
      this.heldSince ??= now
      // Passes more than two ticks apart were not continuous: the machine slept in between.
      const streak = this.holdStreak
      const since = streak && now - streak.lastAt <= 2 * tickMs ? streak.since : now
      this.holdStreak = { since, lastAt: now }
      if (now - since < AUTOMATION_WAKE_HOLD_CAP_MS) {
        return null
      }
      this.holdCapped = true
      this.holdStreak = null
    }
    const heldMs = this.heldSince === null ? 0 : now - this.heldSince
    this.heldSince = null
    // Clamped at 0 for NTP steps back.
    return Math.max(0, Math.min(heldMs, AUTOMATION_WAKE_SETTLE_MS + tickMs))
  }
}
