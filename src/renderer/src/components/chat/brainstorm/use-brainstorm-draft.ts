import { useCallback, useEffect, useRef, useState } from 'react'
import { useRequiredBrainstormEnv } from './brainstorm-env'

const SAVE_DELAY_MS = 600

/**
 * The owner's unsent answer to one step: restored from the host on mount and saved after a short
 * pause in typing, so a restart or another device finds it. Saving never produces an agent turn.
 * `parse` turns what the host returned into `T`, or null when it is not a draft this build wrote;
 * `discard` drops a save still waiting, once the answer is submitted.
 */
export function useBrainstormDraft<T>(
  stepId: string,
  initial: T,
  parse: (raw: unknown) => T | null
): { value: T; update: (next: T) => void; discard: () => void } {
  const { actions } = useRequiredBrainstormEnv()
  const [value, setValue] = useState(initial)
  const edited = useRef(false)
  const pending = useRef<{ draft: T } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveDraft = useRef(actions.saveDraft)
  useEffect(() => {
    saveDraft.current = actions.saveDraft
  }, [actions.saveDraft])

  const flush = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
    const waiting = pending.current
    pending.current = null
    if (waiting) {
      void saveDraft.current(stepId, waiting.draft)
    }
  }, [stepId])

  useEffect(() => {
    let live = true
    void actions.readDraft(stepId).then((raw) => {
      const restored = raw === null ? null : parse(raw)
      if (live && restored !== null && !edited.current) {
        setValue(restored)
      }
    })
    return () => {
      live = false
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- restore once per step so a new identity never overwrites typing
  }, [stepId])

  useEffect(() => flush, [flush])

  const update = useCallback(
    (next: T) => {
      edited.current = true
      setValue(next)
      pending.current = { draft: next }
      if (timer.current !== null) {
        clearTimeout(timer.current)
      }
      timer.current = setTimeout(flush, SAVE_DELAY_MS)
    },
    [flush]
  )
  const discard = useCallback(() => {
    pending.current = null
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }, [])
  return { value, update, discard }
}
