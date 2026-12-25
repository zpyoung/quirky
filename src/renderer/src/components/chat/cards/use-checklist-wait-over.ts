import { useEffect, useState } from 'react'
import { CHECKLIST_WAIT_MS } from '../../../../../shared/completion-claim-display'

/** False while the host may still be judging what a turn that ended at `endedAt` changed. */
export function useChecklistWaitOver(endedAt: number): boolean {
  const [over, setOver] = useState(() => Date.now() - endedAt >= CHECKLIST_WAIT_MS)
  useEffect(() => {
    if (over) {
      return
    }
    const timer = setTimeout(() => setOver(true), CHECKLIST_WAIT_MS)
    return () => clearTimeout(timer)
  }, [over])
  return over
}
