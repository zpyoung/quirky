import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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

/** What one read showed, and for which host, profile and store generation. */
type Shown = { identity: string; status: MercuryLearningStatus | null; error: string | null }

/** One Mercury profile's memory and skills on the host `target` names, read when `shown`, again
 *  after each change, and again whenever `eligibility` changes (the profile's key, consent,
 *  readiness or store moved), never on a timer: reading starts the profile's owner. What it
 *  returns belongs to this host, profile and `generation` only: a read or change begun for another
 *  one neither starts a read nor shows its answer here, and no answer older than the latest does. */
export function useMercuryLearning(
  host: RuntimeClientTarget,
  target: MercuryProfileTarget,
  shown: boolean,
  eligibility: string | null = null,
  generation: number | null = null
): MercuryLearning {
  const supported = useHostCapability(host, MERCURY_LEARNING_CAPABILITY)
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

  const identity = JSON.stringify([environmentId, botId, generation])
  const [shownState, setShown] = useState<Shown>({ identity, status: null, error: null })
  // the identity reads may start and publish for; moved before any effect of the new one runs
  const current = useRef({ identity, read: 0 })
  useLayoutEffect(() => {
    if (current.current.identity !== identity) {
      current.current = { identity, read: 0 }
    }
  }, [identity])

  const refresh = useCallback(async () => {
    // each switch makes a new object, so a read begun before A→B→A never counts as the new A's
    const mine = current.current
    if (mine.identity !== identity) {
      return
    }
    const read = ++mine.read
    const latest = (): boolean => current.current === mine && mine.read === read
    try {
      const next = await callRuntimeRpc<MercuryLearningStatus>(
        stableHost,
        'mercuryLearning.status',
        { target: stableTarget }
      )
      if (latest()) {
        setShown({ identity, status: next, error: null })
      }
    } catch (caught) {
      if (latest()) {
        const error = caught instanceof Error ? caught.message : String(caught)
        setShown((before) => ({
          identity,
          status: before.identity === identity ? before.status : null,
          error
        }))
      }
    }
  }, [stableHost, stableTarget, identity])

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

  const mine = shownState.identity === identity
  return {
    supported,
    status: mine ? shownState.status : null,
    error: mine ? shownState.error : null,
    target: stableTarget,
    read,
    call,
    refresh
  }
}
