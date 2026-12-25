import { useEffect, useMemo, useState } from 'react'
import {
  readStructuredAgentSessionItem,
  supportsStructuredAgentSessionItemDetail
} from '@/runtime/structured-agent-session-client'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  loadVisualSpec,
  readCompleteVisualSpec,
  type VisualRenderItem,
  type VisualSpecState
} from '../../../../../shared/view-spec/visual-item-spec'

const LOADING: VisualSpecState = { kind: 'loading' }

/** The validated spec of a visual item, fetching the whole item first when it arrived shortened. */
export function useVisualSpec(
  item: VisualRenderItem,
  scope: { target: RuntimeClientTarget; sessionId: string }
): VisualSpecState {
  const { target, sessionId } = scope
  const complete = useMemo(() => readCompleteVisualSpec(item), [item])
  const [held, setHeld] = useState<{ itemId: string; state: VisualSpecState } | null>(null)

  useEffect(() => {
    if (complete !== null) {
      setHeld({ itemId: item.itemId, state: complete })
      return
    }
    let live = true
    void loadVisualSpec(item, async () => {
      if (!(await supportsStructuredAgentSessionItemDetail(target))) {
        throw new Error('This host cannot send the whole visual. Update it to see this one.')
      }
      return readStructuredAgentSessionItem(target, sessionId, item.itemId)
    }).then((state) => {
      if (live) {
        setHeld({ itemId: item.itemId, state })
      }
    })
    return () => {
      live = false
    }
  }, [complete, item, target, sessionId])

  if (complete !== null) {
    return complete
  }
  // the revision last read stays up while a newer one loads, so the card keeps its focus
  return held?.itemId === item.itemId ? held.state : LOADING
}
