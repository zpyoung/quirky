import { useEffect, useRef, useState } from 'react'
import { terminalDisplaySettingsRead } from '../transport/settings-read-operations'
import { DEFAULT_MOBILE_TERMINAL_HOST_SETTINGS } from './terminal-display-options'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'

export function useTerminalHostDisplaySettings(
  client: RpcClient | null,
  connState: ConnectionState
) {
  const trimsGutterRef = useRef(true)
  const [terminalHostSettings, setTerminalHostSettings] = useState(
    DEFAULT_MOBILE_TERMINAL_HOST_SETTINGS
  )

  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let stale = false
    void terminalDisplaySettingsRead
      .request(client)
      .then((response) => {
        if (stale) {
          return
        }
        const preference = terminalDisplaySettingsRead.interpret(response)
        if (preference.accepted) {
          trimsGutterRef.current = preference.value.trimsGutter
          setTerminalHostSettings(preference.value.display)
        }
      })
      .catch(() => {
        // Best-effort: an unreachable host leaves the on-by-default trim in place.
      })
    return () => {
      stale = true
    }
  }, [client, connState])

  return { trimsGutterRef, terminalHostSettings }
}
