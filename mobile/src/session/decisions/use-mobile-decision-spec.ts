import { useContext, useEffect, useMemo, useState } from 'react'
import type { RpcClient } from '../../transport/rpc-client'
import {
  isVisualItem,
  loadVisualSpec,
  readCompleteVisualSpec,
  type VisualRenderItem,
  type VisualSpecState
} from '../../../../src/shared/view-spec/visual-item-spec'
import {
  MobileNativeChatItemSourceContext,
  readMobileNativeChatItem
} from '../mobile-native-chat-item-read'

const LOADING: VisualSpecState = { kind: 'loading' }
const NOT_SERVED: VisualSpecState = { kind: 'failed', reason: 'missing' }

type HeldSpec = {
  client: RpcClient | undefined
  sessionId: string | undefined
  item: VisualRenderItem
  state: VisualSpecState
}

/** A decision's checked spec, read whole from the paired host when the phone was sent only its
 *  start. A read that failed is tried again once the host is back. */
export function useMobileDecisionSpec(item: VisualRenderItem, online: boolean): VisualSpecState {
  // read apart: the source object is remade as the chat's other whole reads settle
  const source = useContext(MobileNativeChatItemSourceContext)
  const client = source?.client
  const sessionId = source?.sessionId
  const complete = useMemo(() => readCompleteVisualSpec(item), [item])
  const [held, setHeld] = useState<HeldSpec | null>(null)
  useEffect(() => {
    if (complete !== null) {
      setHeld({ client, sessionId, item, state: complete })
      return
    }
    if (!client || !sessionId || !online) {
      return
    }
    let live = true
    void loadVisualSpec(item, async () => {
      const full = await readMobileNativeChatItem({ client, sessionId }, item.itemId)
      return full && isVisualItem(full) && full.body.viewId === item.body.viewId ? full : null
    }).then((state) => {
      if (live) {
        setHeld({ client, sessionId, item, state })
      }
    })
    return () => {
      live = false
    }
  }, [client, complete, item, online, sessionId])
  if (complete !== null) {
    return complete
  }
  if (!client || !sessionId) {
    return NOT_SERVED
  }
  // the revision last read stays up while a newer one loads
  return held?.item.itemId === item.itemId && held.client === client && held.sessionId === sessionId
    ? held.state
    : LOADING
}
