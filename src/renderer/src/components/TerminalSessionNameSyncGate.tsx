import { useEffect } from 'react'
import { startTerminalSessionNameSync } from '@/lib/terminal-session-name-sync'
import { useAppStore } from '@/store'

export function TerminalSessionNameSyncGate(): null {
  useEffect(
    () =>
      startTerminalSessionNameSync({
        getState: useAppStore.getState,
        subscribe: useAppStore.subscribe
      }),
    []
  )
  return null
}
