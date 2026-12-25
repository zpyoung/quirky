import { useEffect, useState } from 'react'

// setTimeout treats a longer delay as no delay
const MAX_DELAY_MS = 2_147_483_647

/** The time, refreshed once `dueAt` has passed, so a sample that never came stops reading healthy. */
export function useGoalClock(dueAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (dueAt === undefined || dueAt < Date.now()) {
      return
    }
    const delay = Math.min(dueAt - Date.now() + 1, MAX_DELAY_MS)
    const timer = setTimeout(() => setNow(Date.now()), delay)
    return () => clearTimeout(timer)
  }, [dueAt])
  return now
}
