import { useCallback, useRef, useState } from 'react'
import type { View } from 'react-native'
import { useRouter } from 'expo-router'
import {
  pairingFailureMessage,
  startPreProfilePairing,
  type PreProfilePairingAttempt
} from '../transport/pre-profile-pairing-coordinator'
import type { ConnectionLogEntry, PairingOffer } from '../transport/types'
import { useRefreshHostClient } from '../transport/host-client-hooks'
import { loadMobileOnboardingSteps, mobileOnboardingDestination } from './mobile-onboarding-plan'

// Why: cap how long the user stares at "Connecting…" during pairing.
// rpc-client retries forever by design (good for live sessions), but for
// the *initial* pair we want a hard ceiling so a half-broken Tailscale
// route surfaces an actionable error with the log visible, instead of
// spinning silently. ~25s allows for one full connect-timeout + a retry.
const PAIRING_OVERALL_TIMEOUT_MS = 25_000

/**
 * The first pairing with a desktop, shared by the screens that start one: it keeps the connection
 * log, leaves for onboarding on success, and drops the attempt once the screen detaches.
 */
export function usePreProfilePairing(logTag: string) {
  const router = useRouter()
  const refreshHostClient = useRefreshHostClient()
  const [logs, setLogs] = useState<ConnectionLogEntry[]>([])
  // Why: collect logs in a ref so the rpc-client callback (which closures
  // over the initial state setter) always sees the freshest list and we
  // batch fewer setState calls when entries arrive in bursts.
  const logsRef = useRef<ConnectionLogEntry[]>([])
  const mountedRef = useRef(true)
  const activePairingAttemptRef = useRef<PreProfilePairingAttempt | null>(null)

  const setRootRef = useCallback((node: View | null): void => {
    if (node !== null) {
      mountedRef.current = true
      return
    }
    // Why: pairing attempts can outlive the visible route; dispose them when
    // the screen detaches without a passive cleanup-only Effect.
    mountedRef.current = false
    activePairingAttemptRef.current?.dispose()
    activePairingAttemptRef.current = null
  }, [])

  function clearLogs(): void {
    logsRef.current = []
    setLogs([])
  }

  async function pair(offer: PairingOffer, onFailure: (message: string) => void): Promise<void> {
    clearLogs()
    activePairingAttemptRef.current?.dispose()

    const attempt = startPreProfilePairing({
      offer,
      timeoutMs: PAIRING_OVERALL_TIMEOUT_MS,
      connectOptions: {
        onLog: (entry) => {
          if (!mountedRef.current || activePairingAttemptRef.current !== attempt) {
            return
          }
          logsRef.current = [...logsRef.current, entry]
          setLogs(logsRef.current)
        }
      }
    })
    activePairingAttemptRef.current = attempt
    try {
      const { hostId } = await attempt.result
      const attemptIsCurrent = activePairingAttemptRef.current === attempt
      attempt.dispose()
      if (activePairingAttemptRef.current === attempt) {
        activePairingAttemptRef.current = null
      }
      if (!mountedRef.current || !attemptIsCurrent) {
        return
      }
      // Why: re-pairing the same desktop now reuses its existing host id
      // (STA-1840 dedup), so a client cached under that id from an earlier
      // pairing would keep the stale endpoint. Close it so the
      // Refresh any cached client from the newly persisted pairing profile.
      refreshHostClient(hostId)
      const onboardingSteps = await loadMobileOnboardingSteps()
      if (!mountedRef.current) {
        return
      }
      router.replace(mobileOnboardingDestination(onboardingSteps, hostId))
    } catch (err) {
      const timedOut = attempt.timedOut
      const attemptIsCurrent = activePairingAttemptRef.current === attempt
      attempt.dispose()
      if (activePairingAttemptRef.current === attempt) {
        activePairingAttemptRef.current = null
      }
      if (!mountedRef.current || !attemptIsCurrent) {
        return
      }
      console.warn(`[${logTag}] connect failed`, err)
      onFailure(pairingFailureMessage(err, timedOut, PAIRING_OVERALL_TIMEOUT_MS))
    }
  }

  return { logs, setRootRef, clearLogs, pair }
}
