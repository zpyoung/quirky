import { subscribeSystemPowerLifecycle } from './system-power-lifecycle'

export type SystemAwakeClock = { now: () => number; dispose: () => void }

/** Wall time minus the time the Mac slept, so deadlines do not expire across a lid close. */
export function createSystemAwakeClock(wallNow: () => number = Date.now): SystemAwakeClock {
  let slept = 0
  let suspendedAt: number | null = null
  const unsubscribe = subscribeSystemPowerLifecycle({
    onSuspend: () => {
      // Dark wakes can repeat suspend without a resume; the earliest stamp spans the whole sleep.
      suspendedAt ??= wallNow()
    },
    onResume: () => {
      if (suspendedAt !== null) {
        slept += Math.max(0, wallNow() - suspendedAt)
        suspendedAt = null
      }
    }
  })
  return {
    now: () => {
      const wall = wallNow()
      return wall - slept - (suspendedAt === null ? 0 : wall - suspendedAt)
    },
    dispose: unsubscribe
  }
}

let systemAwakeClock: SystemAwakeClock | undefined
export function getSystemAwakeClock(): SystemAwakeClock {
  return (systemAwakeClock ??= createSystemAwakeClock())
}
