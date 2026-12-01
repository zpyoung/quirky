import { useCallback, useRef, useState } from 'react'
import type { MobileBrainstormResult } from './mobile-brainstorm-operations'

/** One in-flight action at a time for a card, with the host's refusal kept for it to show. */
export function useMobileBrainstormSubmission(): {
  busy: boolean
  error: string | null
  setError: (message: string | null) => void
  run: (send: () => Promise<MobileBrainstormResult>) => Promise<void>
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyRef = useRef(false)
  const run = useCallback(async (send: () => Promise<MobileBrainstormResult>) => {
    if (busyRef.current) {
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await send()
      setError(result.ok ? null : result.message)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [])
  return { busy, error, setError, run }
}
