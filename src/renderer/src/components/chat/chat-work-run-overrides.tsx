import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import {
  nativeChatWorkRunOverride,
  withNativeChatWorkRunOverride,
  type NativeChatWorkRunOverrides
} from '../../../../shared/native-chat-work-run-disclosure'

/** A step find is showing. Its run opens, and the step's own disclosure too when `detail`, until
 *  find moves on or the reader makes a newer choice on that run or step. */
export type ChatWorkRunReveal = { stepKey: string; detail: boolean; at: number }

export type ChatWorkRunRevealTarget = { stepKey: string; detail: boolean }

export type ChatWorkRunOverridesStore = {
  overrides: NativeChatWorkRunOverrides
  /** Records the reader opening or closing a run with these members. */
  choose: (stepKeys: readonly string[], open: boolean) => void
  reveal: ChatWorkRunReveal | null
  /** Shows a step for find; null hands every run and step back to what it showed before. */
  setReveal: (target: ChatWorkRunRevealTarget | null) => void
}

const ChatWorkRunOverridesContext = createContext<ChatWorkRunOverridesStore | null>(null)

const NO_OVERRIDES: NativeChatWorkRunOverrides = new Map()

type StoreState = {
  scopeKey: string
  overrides: NativeChatWorkRunOverrides
  reveal: ChatWorkRunReveal | null
}

/**
 * The open chat's manual run choices, held above the rows so a row that unmounts keeps them.
 * A new `scopeKey` (another chat, or the session replaced under a new epoch) starts empty.
 * Find's reveal is a layer over the choices, never one of them, so ending it puts back exactly
 * what the reader had.
 */
export function useChatWorkRunOverridesStore(scopeKey: string): ChatWorkRunOverridesStore {
  const [state, setState] = useState<StoreState>(() => ({
    scopeKey,
    overrides: NO_OVERRIDES,
    reveal: null
  }))
  const order = useRef(0)
  const current = state.scopeKey === scopeKey ? state : null
  const overrides = current?.overrides ?? NO_OVERRIDES
  const reveal = current?.reveal ?? null
  const choose = useCallback(
    (stepKeys: readonly string[], open: boolean) => {
      order.current += 1
      const at = order.current
      setState((previous) => {
        const own = previous.scopeKey === scopeKey ? previous : null
        return {
          scopeKey,
          overrides: withNativeChatWorkRunOverride(
            own?.overrides ?? NO_OVERRIDES,
            stepKeys,
            open,
            at
          ),
          reveal: own?.reveal ?? null
        }
      })
    },
    [scopeKey]
  )
  const setReveal = useCallback(
    (target: ChatWorkRunRevealTarget | null) => {
      order.current += 1
      const at = order.current
      setState((previous) => {
        const own = previous.scopeKey === scopeKey ? previous : null
        const held = own?.reveal ?? null
        if (
          held === target ||
          (held && target && held.stepKey === target.stepKey && held.detail === target.detail)
        ) {
          return previous
        }
        return {
          scopeKey,
          overrides: own?.overrides ?? NO_OVERRIDES,
          reveal: target ? { ...target, at } : null
        }
      })
    },
    [scopeKey]
  )
  return useMemo(
    () => ({ overrides, choose, reveal, setReveal }),
    [choose, overrides, reveal, setReveal]
  )
}

export const ChatWorkRunOverridesProvider = ChatWorkRunOverridesContext.Provider

/** Whether find's reveal still opens a run with these members: it names one of them and the
 *  reader has chosen nothing on the run since. */
export function chatWorkRunRevealHolds(
  overrides: NativeChatWorkRunOverrides,
  stepKeys: readonly string[],
  reveal: ChatWorkRunReveal | null
): boolean {
  if (!reveal || !stepKeys.includes(reveal.stepKey)) {
    return false
  }
  return stepKeys.every((key) => (overrides.get(key)?.at ?? 0) < reveal.at)
}

/** This run's manual choice, or open while find shows one of its steps, and the setter for the
 *  reader's choice; local to the run outside a chat's store. */
export function useChatWorkRunOverride(
  stepKeys: readonly string[]
): [boolean | undefined, (open: boolean) => void] {
  const store = useContext(ChatWorkRunOverridesContext)
  const [local, setLocal] = useState<boolean | undefined>(undefined)
  const choose = store?.choose
  const set = useCallback(
    (open: boolean) => {
      setLocal(open)
      choose?.(stepKeys, open)
    },
    [choose, stepKeys]
  )
  if (!store) {
    return [local, set]
  }
  return [
    chatWorkRunRevealHolds(store.overrides, stepKeys, store.reveal)
      ? true
      : nativeChatWorkRunOverride(store.overrides, stepKeys),
    set
  ]
}

/** When find shows this step's own detail, the reveal's order stamp; otherwise null. */
export function useChatWorkRunStepReveal(stepKey: string | null): number | null {
  const reveal = useContext(ChatWorkRunOverridesContext)?.reveal
  return reveal && reveal.detail && stepKey !== null && reveal.stepKey === stepKey
    ? reveal.at
    : null
}

/** When find shows this step at all, its detail or only its row, the reveal's order stamp. */
export function useChatWorkRunStepRevealAny(stepKey: string | null): number | null {
  const reveal = useContext(ChatWorkRunOverridesContext)?.reveal
  return reveal && stepKey !== null && reveal.stepKey === stepKey ? reveal.at : null
}

/** The chat's setter for find's reveal, absent outside a chat's store. */
export function useChatWorkRunRevealSetter(): ChatWorkRunOverridesStore['setReveal'] | undefined {
  return useContext(ChatWorkRunOverridesContext)?.setReveal
}
