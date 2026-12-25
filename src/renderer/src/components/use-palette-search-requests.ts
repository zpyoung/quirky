import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { forEachWithConcurrency } from '../../../shared/map-with-concurrency'
import { TASK_SEARCH_DEBOUNCE_MS } from './task-page-source-context'

export type PaletteSearchRequest<T> = { id: string; label: string; run: () => Promise<T> }
type Snapshot<T> = {
  key: string
  session: object
  results: T[]
  loading: boolean
  failures: string[]
}
const NO_FAILURES: string[] = []

/** Shows each source's answer as it arrives. Answers to an earlier query or palette are dropped. */
export function usePaletteSearchRequests<T>({
  visible,
  enabled,
  requestKey,
  buildRequests
}: {
  visible: boolean
  enabled: boolean
  /** Everything a request depends on. */
  requestKey: string
  buildRequests: (signal: AbortSignal) => PaletteSearchRequest<T>[]
}) {
  const [snapshot, setSnapshot] = useState<Snapshot<T> | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)
  const session = useMemo(() => ({ visible }), [visible])
  const key = `${retryNonce}:${requestKey}`
  const requestsFor = useEffectEvent(buildRequests)
  useEffect(() => {
    if (!enabled) {
      return
    }
    const controller = new AbortController()
    const resultsByRequest = new Map<string, T>()
    const failures: string[] = []
    const requests = requestsFor(controller.signal)
    let loadingVisible = false
    let pending = requests.length
    const publish = (): void => {
      if (!controller.signal.aborted) {
        setSnapshot({
          key,
          session,
          results: requests.flatMap(({ id }) => {
            const result = resultsByRequest.get(id)
            return result === undefined ? [] : [result]
          }),
          loading: pending > 0 && loadingVisible,
          failures: [...failures]
        })
      }
    }
    const loadingTimer = setTimeout(() => {
      loadingVisible = true
      publish()
    }, TASK_SEARCH_DEBOUNCE_MS + 200)
    const debounce = setTimeout(() => {
      void forEachWithConcurrency(requests, 4, async (request) => {
        if (controller.signal.aborted) {
          return
        }
        try {
          resultsByRequest.set(request.id, await request.run())
        } catch {
          if (!controller.signal.aborted) {
            failures.push(request.label)
          }
        } finally {
          pending -= 1
          publish()
        }
      }).then(() => {
        clearTimeout(loadingTimer)
        publish()
      })
      if (requests.length === 0) {
        publish()
      }
    }, TASK_SEARCH_DEBOUNCE_MS)
    return () => {
      controller.abort()
      clearTimeout(debounce)
      clearTimeout(loadingTimer)
    }
  }, [enabled, session, key])
  const current = enabled && snapshot?.key === key && snapshot.session === session ? snapshot : null
  return {
    results: current?.results,
    loading: current?.loading ?? false,
    failures: current?.failures ?? NO_FAILURES,
    retry: (): void => setRetryNonce((value) => value + 1)
  }
}
