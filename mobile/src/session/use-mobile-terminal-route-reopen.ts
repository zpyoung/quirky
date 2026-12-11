import { useEffect, useRef, useState } from 'react'
import { TerminalMobileReopenId } from '../../../src/shared/rpc-contract/terminal-reconnect-params'
import { usePageBridgeClient } from '../transport/client-context.web'

export function useMobileTerminalRouteReopen({
  activeHandle,
  terminalsLoaded,
  showNativeChat,
  reopenActiveTerminal
}: {
  activeHandle: string | null
  terminalsLoaded: boolean
  showNativeChat: boolean
  reopenActiveTerminal: (handle: string, id: string) => void
}): void {
  const client = usePageBridgeClient()
  const [request, setRequest] = useState(
    () => client.getShellSession()?.route?.params?.mobileReopenId ?? ''
  )
  const applied = useRef('')

  useEffect(() => {
    return client.onRouteUpdate((route) => setRequest(route?.params?.mobileReopenId ?? ''))
  }, [client])

  useEffect(() => {
    if (!request || !terminalsLoaded) {
      return
    }
    // A repeated bridge init can retry the clear but cannot apply the gesture twice.
    if (request !== applied.current) {
      applied.current = request
      if (activeHandle && !showNativeChat && TerminalMobileReopenId.safeParse(request).success) {
        reopenActiveTerminal(activeHandle, request)
      }
    }
    client.clearRouteParam('mobileReopenId', request)
  }, [activeHandle, client, reopenActiveTerminal, request, showNativeChat, terminalsLoaded])
}
