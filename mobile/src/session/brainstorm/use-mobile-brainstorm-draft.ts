import { useCallback, useEffect, useRef, useState } from 'react'
import {
  readMobileBrainstormDraft,
  serializeMobileBrainstormDraft,
  type MobileBrainstormDraft,
  type MobileBrainstormDraftKind
} from './mobile-brainstorm-answers'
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
  kind: MobileBrainstormDraftKind,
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
        setDraft(readMobileBrainstormDraft(stored, kind))
      }
    })
    return () => {
      current = false
    }
  }, [actions, stepId, kind, active])

  useEffect(() => {
    if (!actions || !active || !touched.current) {
      return
    }
    const stored = serializeMobileBrainstormDraft(draft, kind)
    if (stored === null) {
      return
    }
    const timer = setTimeout(() => {
      void actions.draft(stepId, stored)
    }, DRAFT_SYNC_DELAY_MS)
    return () => clearTimeout(timer)
  }, [actions, active, draft, kind, stepId])

  const update = useCallback((patch: MobileBrainstormDraft) => {
    touched.current = true
    setDraft((previous) => ({ ...previous, ...patch }))
  }, [])
  return { draft, update }
}
