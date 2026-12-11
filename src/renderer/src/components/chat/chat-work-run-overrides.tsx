import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import {
  nativeChatWorkRunOverride,
  withNativeChatWorkRunOverride,
  type NativeChatWorkRunOverrides
} from '../../../../shared/native-chat-work-run-disclosure'

export type ChatWorkRunOverridesStore = {
  overrides: NativeChatWorkRunOverrides
  /** Records the reader opening or closing a run with these members. */
  choose: (stepKeys: readonly string[], open: boolean) => void
}

const ChatWorkRunOverridesContext = createContext<ChatWorkRunOverridesStore | null>(null)

const NO_OVERRIDES: NativeChatWorkRunOverrides = new Map()

/**
 * The open chat's manual run choices, held above the rows so a row that unmounts keeps them.
 * A new `scopeKey` (another chat, or the session replaced under a new epoch) starts empty.
 */
export function useChatWorkRunOverridesStore(scopeKey: string): ChatWorkRunOverridesStore {
  const [state, setState] = useState<{ scopeKey: string; overrides: NativeChatWorkRunOverrides }>(
    () => ({ scopeKey, overrides: NO_OVERRIDES })
  )
  const order = useRef(0)
  const overrides = state.scopeKey === scopeKey ? state.overrides : NO_OVERRIDES
  const choose = useCallback(
    (stepKeys: readonly string[], open: boolean) => {
      order.current += 1
      const at = order.current
      setState((current) => ({
        scopeKey,
        overrides: withNativeChatWorkRunOverride(
          current.scopeKey === scopeKey ? current.overrides : NO_OVERRIDES,
          stepKeys,
          open,
          at
        )
      }))
    },
    [scopeKey]
  )
  return useMemo(() => ({ overrides, choose }), [choose, overrides])
}

export const ChatWorkRunOverridesProvider = ChatWorkRunOverridesContext.Provider

/** This run's manual choice and the setter for it; local to the run outside a chat's store. */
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
  return [store ? nativeChatWorkRunOverride(store.overrides, stepKeys) : local, set]
}
