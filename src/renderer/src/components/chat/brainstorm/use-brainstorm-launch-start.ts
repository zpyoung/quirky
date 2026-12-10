import { useCallback, useEffect, useRef } from 'react'

type WaitingIdea = { idea: string; settle: (started: boolean) => void }

/**
 * Starts a brainstorm from the composer in a chat at any point of its launch. A draft chat has no
 * host session to hold a brainstorm, and a chat whose launch failed has none either, so the start
 * creates or relaunches it, as a send would, and the idea waits until the chat has a runtime
 * fence; the returned promise settles then, so the composer keeps the idea until the brainstorm is
 * running and drops nothing if the launch fails. A chat still starting takes no start, as it takes
 * no send.
 */
export function useBrainstormLaunchStart(args: {
  fence: number | null
  draft: boolean
  starting: boolean
  failed: boolean
  /** Creates a draft chat or relaunches a failed one; false when neither could begin. */
  openChat: () => boolean
  start: (idea: string) => Promise<boolean>
}): (idea: string) => Promise<boolean> {
  const { fence, draft, starting, failed, openChat, start } = args
  const waiting = useRef<WaitingIdea | null>(null)
  const startRef = useRef(start)
  useEffect(() => {
    startRef.current = start
  }, [start])

  useEffect(() => {
    const pending = waiting.current
    if (!pending) {
      return
    }
    if (failed) {
      waiting.current = null
      pending.settle(false)
    } else if (fence !== null && !starting) {
      waiting.current = null
      void startRef.current(pending.idea).then(pending.settle)
    }
  }, [failed, fence, starting])

  useEffect(
    () => () => {
      waiting.current?.settle(false)
      waiting.current = null
    },
    []
  )

  return useCallback(
    async (idea: string): Promise<boolean> => {
      if (waiting.current) {
        return false
      }
      if (draft || failed) {
        if (!openChat()) {
          return false
        }
        return new Promise<boolean>((settle) => {
          waiting.current = { idea, settle }
        })
      }
      return starting ? false : start(idea)
    },
    [draft, failed, openChat, start, starting]
  )
}
