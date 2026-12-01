import { useCallback, useEffect, useRef, useState } from 'react'
import { readMobileBrainstormDraft, type MobileBrainstormDraft } from './mobile-brainstorm-answers'
import type { MobileBrainstormActions } from './mobile-brainstorm-operations'

const DRAFT_SYNC_DELAY_MS = 600
const NO_DRAFT: MobileBrainstormDraft = {}

/**
 * The owner's unsent answer to one open step, restored from the host and synced back after a pause
 * in typing. A draft never reaches the agent; only a submit does.
 */
export function useMobileBrainstormDraft(
  actions: MobileBrainstormActions | null,
  stepId: string,
  active: boolean
): { draft: MobileBrainstormDraft; update: (patch: MobileBrainstormDraft) => void } {
  const [draft, setDraft] = useState<MobileBrainstormDraft>(NO_DRAFT)
  const touched = useRef(false)

  useEffect(() => {
    if (!actions || !active) {
      return
    }
    let current = true
    void actions.readDraft(stepId).then((stored) => {
      if (current && !touched.current && stored !== null) {
        setDraft(readMobileBrainstormDraft(stored))
      }
    })
    return () => {
      current = false
    }
  }, [actions, stepId, active])

  useEffect(() => {
    if (!actions || !active || !touched.current) {
      return
    }
    const timer = setTimeout(() => {
      void actions.draft(stepId, draft)
    }, DRAFT_SYNC_DELAY_MS)
    return () => clearTimeout(timer)
  }, [actions, active, draft, stepId])

  const update = useCallback((patch: MobileBrainstormDraft) => {
    touched.current = true
    setDraft((previous) => ({ ...previous, ...patch }))
  }, [])
  return { draft, update }
}
