import { useEffect, useRef, useState } from 'react'
import type { LoopHost } from '../loop-host'
import { loopHostApi, type LoopHostApi } from '../loop-host-api'

export type LoopHostRead<T> = {
  status: 'idle' | 'loading' | 'ready' | 'failed'
  /** The last answer, kept while a newer one loads or can't be read. */
  data: T | null
}

/** Reads from the loop's host once per `key`; a null key asks for nothing. */
export function useLoopHostRead<T>(
  { blocked, target }: LoopHost,
  key: string | null,
  read: (api: LoopHostApi) => Promise<T>
): LoopHostRead<T> {
  const [result, setResult] = useState<LoopHostRead<T>>({ status: 'idle', data: null })
  const latestRead = useRef(read)
  latestRead.current = read
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const readable = target !== null && blocked === null

  useEffect(() => {
    if (key === null) {
      return
    }
    if (!readable) {
      setResult(({ data }) => ({ status: data === null ? 'failed' : 'ready', data }))
      return
    }
    let cancelled = false
    setResult(({ data }) => ({ status: 'loading', data }))
    const api = loopHostApi(
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
    )
    latestRead
      .current(api)
      .then((data) => {
        if (!cancelled) {
          setResult({ status: 'ready', data })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResult(({ data }) => ({ status: 'failed', data }))
        }
      })
    return () => {
      cancelled = true
    }
  }, [key, readable, environmentId])
  return result
}
