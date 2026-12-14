import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  MERCURY_LEARNING_CAPABILITY,
  type MercuryLearningStatus
} from '../../../shared/mercury-learning'
import type { MercuryProfileTarget } from '../../../shared/mercury-profiles'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { callRuntimeRpc } from './runtime-rpc-client'
import { useHostCapability } from './use-mercury-profiles'

export type MercuryLearning = {
  /** Whether the host answers `mercuryLearning.*`; null until its capabilities are known. */
  supported: boolean | null
  status: MercuryLearningStatus | null
  error: string | null
  /** The profile this reads, kept the same object while it names the same profile. */
  target: MercuryProfileTarget
  /** Reads from the host without changing anything. */
  read: <T>(method: string, params: object) => Promise<T>
  /** Runs one change on the host and reads the status again, whatever the change's outcome. */
  call: <T>(method: string, params: object) => Promise<T>
  refresh: () => Promise<void>
}

/** One Mercury profile's memory and skills on the host `target` names, read when `shown`, again
 *  after each change, and again whenever `eligibility` changes (the profile's key, consent,
 *  readiness or store moved), never on a timer: reading starts the profile's owner. An answer for
 *  another host or profile, or older than the latest read, is never shown. */
export function useMercuryLearning(
  host: RuntimeClientTarget,
  target: MercuryProfileTarget,
  shown: boolean,
  eligibility: string | null = null
): MercuryLearning {
  const supported = useHostCapability(host, MERCURY_LEARNING_CAPABILITY)
  const [status, setStatus] = useState<MercuryLearningStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const botId = target.role === 'bot' ? target.botId : null
  const environmentId = host.kind === 'environment' ? host.environmentId : null
  const stableHost = useMemo<RuntimeClientTarget>(
    () => (environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }),
    [environmentId]
  )
  const stableTarget = useMemo<MercuryProfileTarget>(
    () => (botId === null ? { role: 'avatar' } : { role: 'bot', botId }),
    [botId]
  )

  const latest = useRef(0)
  const refresh = useCallback(async () => {
    const read = ++latest.current
    try {
      const next = await callRuntimeRpc<MercuryLearningStatus>(
        stableHost,
        'mercuryLearning.status',
        { target: stableTarget }
      )
      if (read === latest.current) {
        setStatus(next)
        setError(null)
      }
    } catch (caught) {
      if (read === latest.current) {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    }
  }, [stableHost, stableTarget])

  // another host or profile starts from nothing, so its first read never shows the last one's
  useEffect(() => {
    latest.current += 1
    setStatus(null)
    setError(null)
  }, [stableHost, stableTarget])

  useEffect(() => {
    if (shown && supported === true) {
      void refresh()
    }
  }, [refresh, shown, supported, eligibility])

  const call = useCallback(
    async <T>(method: string, params: object): Promise<T> => {
      try {
        return await callRuntimeRpc<T>(stableHost, method, params)
      } finally {
        void refresh()
      }
    },
    [stableHost, refresh]
  )

  const read = useCallback(
    <T>(method: string, params: object): Promise<T> =>
      callRuntimeRpc<T>(stableHost, method, params),
    [stableHost]
  )

  return { supported, status, error, target: stableTarget, read, call, refresh }
}
