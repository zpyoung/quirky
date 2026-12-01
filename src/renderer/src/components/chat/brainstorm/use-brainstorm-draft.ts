import { useCallback, useEffect, useRef, useState } from 'react'
import type { BrainstormAnswer } from '../../../../../shared/agent-session-brainstorm/brainstorm-events'
import { useRequiredBrainstormEnv } from './brainstorm-env'

const SAVE_DELAY_MS = 600

function isDraftOfKind(raw: unknown, kind: string): boolean {
  return typeof raw === 'object' && raw !== null && 'kind' in raw && raw.kind === kind
}

/**
 * The owner's unsent answer to one step: restored from the host on mount and saved after a short
 * pause in typing, so a restart or another device finds it. Saving never produces an agent turn.
 * A draft is stored as a partial answer carrying the step's `kind`, the shape every client reads, so
 * one saved on another device restores here. `parse` turns the stored fields into `T`, or null when
 * they do not fit; a draft of another kind never reaches it. `discard` drops a save still waiting,
 * once the answer is submitted.
 */
export function useBrainstormDraft<T extends object>(
  stepId: string,
  kind: BrainstormAnswer['kind'],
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
      void saveDraft.current(stepId, { ...waiting.draft, kind })
    }
  }, [stepId, kind])

  useEffect(() => {
    let live = true
    void actions.readDraft(stepId).then((raw) => {
      const restored = isDraftOfKind(raw, kind) ? parse(raw) : null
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
