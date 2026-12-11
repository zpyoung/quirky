import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { CalmReconnectClock } from '../../../src/shared/calm-reconnect-notice'
import type { ConnectionState } from './types'

export function useCalmMobileConnection(
  hostId: string | undefined,
  state: ConnectionState,
  lastConnectedAt: number | null
): ConnectionState {
  const clock = useMemo(() => new CalmReconnectClock(), [hostId])
  const notice = useSyncExternalStore(clock.subscribe, clock.getSnapshot, () => null)
  const recovering =
    lastConnectedAt !== null &&
    (state === 'reconnecting' || state === 'connecting' || state === 'handshaking')
  const action = state === 'auth-failed' || state === 'disconnected'
  const mode = action ? 'action' : recovering ? 'recovering' : 'healthy'
  useLayoutEffect(() => clock.setMode(mode), [clock, mode])
  if (action || lastConnectedAt === null) {
    return state
  }
  const revealed = notice?.shownAt != null
  if (recovering) {
    return revealed ? 'reconnecting' : 'connected'
  }
  return state === 'connected' && revealed ? 'reconnecting' : state
}
