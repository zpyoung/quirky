import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { UseMobileDictationResult } from '../hooks/mobile-dictation-session-state'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { loadHosts } from '../transport/host-store'
import { useHostDisplay, type HostDisplaySource } from '../transport/use-host-display'
import type { MobileDictationLive } from './mobile-dictation-live-context'
import { dictationFailureReason } from './mobile-dictation-controls-copy'

// What every dictation control reads while one runs or waits for Retry: meter, engine, computer name, cancel and Retry.
export function useMobileDictationLive(
  dictation: Pick<UseMobileDictationResult, 'meter' | 'engine' | 'failure' | 'retry'>,
  cancel: () => void,
  hostId: string
): MobileDictationLive {
  const cancelLatest = useRef(cancel)
  useLayoutEffect(() => {
    cancelLatest.current = cancel
  }, [cancel])
  const stableCancel = useCallback(() => cancelLatest.current(), [])
  const computerName = useDictationComputerName(hostId)
  const t = useMobileTranslation()
  const { meter, engine, failure, retry } = dictation
  const failureReason = failure === null ? null : dictationFailureReason(failure, t)
  return useMemo(
    () => ({
      meter,
      engine,
      computerName,
      cancel: stableCancel,
      failureReason,
      retry: () => void retry()
    }),
    [meter, engine, computerName, stableCancel, failureReason, retry]
  )
}

// The computer that transcribes a session's dictation; null when another server runs the workspace and the phone lacks its name.
export function useDictationComputerName(hostId: string): string | null {
  const [hostProfile, setHostProfile] = useState<HostDisplaySource | null>(null)
  useEffect(() => {
    if (!hostId) {
      setHostProfile(null)
      return
    }
    let stale = false
    void loadHosts()
      .then((hosts) => {
        if (!stale) {
          setHostProfile(hosts.find((h) => h.id === hostId) ?? null)
        }
      })
      .catch(() => {
        if (!stale) {
          setHostProfile(null)
        }
      })
    return () => {
      stale = true
    }
  }, [hostId])
  const hostTitle = useHostDisplay(hostProfile).title
  const onPairedHost = useWorkspaceExecutionHost() === undefined
  return onPairedHost && hostProfile && hostTitle ? hostTitle : null
}
