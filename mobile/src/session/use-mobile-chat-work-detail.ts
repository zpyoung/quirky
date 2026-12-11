import { useEffect, useState } from 'react'
import type { NativeChatWorkDetail } from '../../../src/shared/native-chat-appearance-settings'
import type { RpcClient } from '../transport/rpc-client'
import { readMobileChatWorkDetail } from './mobile-native-chat-work-detail-preference'

/**
 * The serving host's Work detail for the open chat, read when the chat opens and again on each
 * reconnect. Null until the host answers, and for a host that predates the setting, so the
 * transcript keeps its own default. A read that fails keeps the value the host last gave.
 */
export function useMobileChatWorkDetail({
  client,
  connected,
  sessionKey
}: {
  client: RpcClient | null
  connected: boolean
  sessionKey: string | null
}): NativeChatWorkDetail | null {
  const [read, setRead] = useState<{
    client: RpcClient
    value: NativeChatWorkDetail | null
  } | null>(null)
  useEffect(() => {
    if (!client || !connected || sessionKey === null) {
      return
    }
    let current = true
    void readMobileChatWorkDetail(client).then((value) => {
      if (current && value !== undefined) {
        setRead({ client, value })
      }
    })
    return () => {
      current = false
    }
  }, [client, connected, sessionKey])
  return read?.client === client ? read.value : null
}
