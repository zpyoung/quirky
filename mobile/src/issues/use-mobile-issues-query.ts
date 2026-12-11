import { useCallback, useEffect, useState } from 'react'
import { AppState } from 'react-native'
import type { RpcClient } from '../transport/rpc-client'

export function useMobileIssuesQuery<T>(read: () => Promise<T>, revision = 0) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{
    read: () => Promise<T>
    value: T | null
    error: string | null
  } | null>(null)
  const retry = useCallback(() => setAttempt((current) => current + 1), [])
  useEffect(() => {
    let current = true
    void read().then(
      (value) => {
        if (current) {
          setResult({ read, value, error: null })
        }
      },
      (error: unknown) => {
        if (current) {
          setResult((last) => ({
            read,
            value: last?.read === read ? last.value : null,
            error: error instanceof Error ? error.message : String(error)
          }))
        }
      }
    )
    return () => {
      current = false
    }
  }, [read, attempt, revision])
  return {
    value: result?.read === read ? result.value : null,
    error: result?.read === read ? result.error : null,
    retry
  }
}

const SERVER_REFRESH_INTERVAL_MS = 15_000

export function useMobileIssuesRevision(
  client: RpcClient,
  project: string,
  relayed: boolean,
  connected: boolean
) {
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((current) => current + 1), [])
  useEffect(() => {
    if (!connected) {
      return
    }
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refresh()
      }
    })
    // The existing client event stream is desktop-owned; only relay RPCs for the server's Issues.
    if (relayed) {
      refresh()
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') {
          refresh()
        }
      }, SERVER_REFRESH_INTERVAL_MS)
      return () => {
        clearInterval(timer)
        foreground.remove()
      }
    }
    const unsubscribe = client.subscribe('runtime.clientEvents.subscribe', null, (event) => {
      if (typeof event !== 'object' || event === null || !('type' in event)) {
        return
      }
      if (
        event.type === 'ready' ||
        (event.type === 'issuesChanged' &&
          'projectKeys' in event &&
          Array.isArray(event.projectKeys) &&
          event.projectKeys.includes(project))
      ) {
        refresh()
      }
    })
    return () => {
      unsubscribe()
      foreground.remove()
    }
  }, [client, project, relayed, connected, refresh])
  return { revision, refresh }
}
