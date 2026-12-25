import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

export type ChatInspection<Inspection, Change, Refusal> = {
  inspection: Inspection | null
  /** The last read failed; `inspection` is what an earlier one answered. */
  failed: boolean
  changing: boolean
  problem: Refusal | 'not-reached' | null
  reload: () => void
  /** Whether the host made the change. */
  change: (change: Change) => Promise<boolean>
}

type Changed<Inspection, Refusal> =
  | { ok: true; inspection: Inspection }
  | { ok: false; reason: Refusal }

export type InspectedChat = {
  target: RuntimeClientTarget
  sessionId: string
  /** Changes when a turn starts or ends, which is when the last request does. */
  turn: string
  /** Counts the changes made to anything the next request is planned from. */
  changes: number
  /** Raises it, so everything planned from the same is read again. */
  changed: () => void
}

/** Something a chat's host keeps, read again whenever `turn` or `changes` does. `methods` and
 *  `changed` must stay the same objects between renders. */
export function useChatInspection<Inspection, Change, Answer, Refusal extends string>(
  { target, sessionId, turn, changes, changed }: InspectedChat,
  methods: {
    read: string
    change: string
    outcome: (answer: Answer) => Changed<Inspection, Refusal>
  }
): ChatInspection<Inspection, Change, Refusal> {
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [failed, setFailed] = useState(false)
  const [changing, setChanging] = useState(false)
  const [problem, setProblem] = useState<Refusal | 'not-reached' | null>(null)
  const [reads, setReads] = useState(0)
  /** A read that started before a change must not undo it on screen. */
  const newest = useRef(0)

  useEffect(() => {
    const read = new AbortController()
    const order = ++newest.current
    void callRuntimeRpc<Inspection>(target, methods.read, { sessionId }, { signal: read.signal })
      .then((next) => {
        if (!read.signal.aborted && order === newest.current) {
          setInspection(next)
          setFailed(false)
        }
      })
      .catch(() => {
        if (!read.signal.aborted && order === newest.current) {
          setFailed(true)
        }
      })
    return () => read.abort()
  }, [methods, reads, sessionId, target, turn, changes])

  const reload = useCallback(() => setReads((count) => count + 1), [])
  const change = useCallback(
    async (next: Change): Promise<boolean> => {
      setChanging(true)
      setProblem(null)
      try {
        const outcome = methods.outcome(
          await callRuntimeRpc<Answer>(target, methods.change, { sessionId, change: next })
        )
        if (outcome.ok) {
          newest.current++
          setInspection(outcome.inspection)
          setFailed(false)
          changed()
          return true
        }
        setProblem(outcome.reason)
        if (outcome.reason === 'changed') {
          reload()
        }
        return false
      } catch {
        setProblem('not-reached')
        return false
      } finally {
        setChanging(false)
      }
    },
    [changed, methods, reload, sessionId, target]
  )
  return { inspection, failed, changing, problem, reload, change }
}
