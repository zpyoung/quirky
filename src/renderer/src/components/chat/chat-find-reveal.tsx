import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  type RefObject,
  type SyntheticEvent
} from 'react'
import {
  createChatFindStepTextCache,
  type ChatFindStepText,
  type ChatFindStepWords
} from './chat-find-step-text'
import type { ChatTranscriptSource } from './chat-transcript-plan'
import {
  useChatWorkRunStepReveal,
  useChatWorkRunStepRevealAny,
  type ChatWorkRunRevealTarget
} from './chat-work-run-overrides'

/** What a drawn work run offers find: its steps' text, and the chat's reveal for its steps. */
export type ChatFindRun = {
  steps: readonly ChatFindStepText[]
  reveal: ((target: ChatWorkRunRevealTarget | null) => void) | undefined
}

/** A work run's element (`data-chat-find-run`); find looks the run up by that element. */
export const CHAT_FIND_RUN_SELECTOR = '[data-chat-find-run]'
/** Changes whenever the run's step text does, so find re-searches without watching the text. */
export const CHAT_FIND_RUN_REVISION_ATTRIBUTE = 'data-chat-find-revision'
/** A step's element, keyed by `data-chat-find-step`. Find reads a step from its text, never from
 *  what it draws, so one is counted the same open or folded. */
export const CHAT_FIND_STEP_SELECTOR = '[data-chat-find-step]'
/** Where a step draws one of its fields: `data-chat-find-field` holds the field's name. */
export function chatFindFieldSelector(field: string): string {
  return `[data-chat-find-field="${field}"]`
}

const runsByElement = new WeakMap<Element, ChatFindRun>()

/** The work run drawn by `element`, if it published its steps. */
export function chatFindRunOf(element: Element): ChatFindRun | undefined {
  return runsByElement.get(element)
}

/** Publishes a drawn run's steps to find, keyed by the run's element. */
export function useChatFindRunPublisher(
  ref: RefObject<HTMLElement | null>,
  run: ChatFindRun
): void {
  const { steps, reveal } = run
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    runsByElement.set(element, { steps, reveal })
    return () => {
      runsByElement.delete(element)
    }
  }, [ref, reveal, steps])
}

/**
 * The steps' searchable text in run order, reused per step until its revision or loaded output
 * moves, and a revision number that changes only when some step's text did.
 */
export function useChatFindStepTexts(
  stepKeys: readonly string[],
  sources: ReadonlyMap<string, ChatTranscriptSource>,
  loadedOutputs: ReadonlyMap<string, string>,
  words: ChatFindStepWords
): { steps: readonly ChatFindStepText[]; revision: number } {
  const [textOf] = useState(() => createChatFindStepTextCache(words))
  const [held, setHeld] = useState<{ steps: readonly ChatFindStepText[]; revision: number }>({
    steps: [],
    revision: 0
  })
  const steps = stepKeys.flatMap((key) => {
    const text = textOf(key, sources.get(key), loadedOutputs.get(key))
    return text ? [text] : []
  })
  if (
    steps.length !== held.steps.length ||
    steps.some((step, index) => step !== held.steps[index])
  ) {
    const next = { steps, revision: held.revision + 1 }
    setHeld(next)
    return next
  }
  return held
}

const ChatFindStepKeyContext = createContext<string | null>(null)

/** Tells a row drawn as a work run step which step it is. */
export const ChatFindStepKeyProvider = ChatFindStepKeyContext.Provider

/**
 * A step's own `<details>` disclosure that find can open while it shows a match inside. It starts
 * open when `autoOpen` holds and opens again whenever `autoOpen` turns true, as when a visible
 * step fails. The reader's toggle wins: toggling while find holds it open keeps the reader's
 * choice after find moves on. Outside a work run step this is a plain disclosure.
 */
export function useChatFindStepDisclosure(
  autoOpen: boolean,
  stepKey?: string
): { open: boolean; onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => void } {
  const contextKey = useContext(ChatFindStepKeyContext)
  const revealAt = useChatWorkRunStepReveal(stepKey ?? contextKey)
  const [open, setOpen] = useState(autoOpen)
  const [autoOpenSeen, setAutoOpenSeen] = useState(autoOpen)
  if (autoOpen !== autoOpenSeen) {
    setAutoOpenSeen(autoOpen)
    if (autoOpen) {
      setOpen(true)
    }
  }
  const [yieldedAt, setYieldedAt] = useState<number | null>(null)
  const revealed = revealAt !== null && revealAt !== yieldedAt
  const shown = open || revealed
  const onToggle = useCallback(
    (event: SyntheticEvent<HTMLDetailsElement>) => {
      const next = event.currentTarget.open
      // toggle also fires when React sets `open` itself; only a change against it is the reader's
      if (next === shown) {
        return
      }
      setOpen(next)
      if (revealed) {
        setYieldedAt(revealAt)
      }
    },
    [revealAt, revealed, shown]
  )
  return { open: shown, onToggle }
}

/**
 * Whether find currently shows this step, so a truncated field it draws can unwrap while its
 * hit is active and re-truncate when find moves on. The reader's own disclosure is untouched.
 */
export function useChatFindStepReveal(stepKey?: string): boolean {
  const contextKey = useContext(ChatFindStepKeyContext)
  return useChatWorkRunStepRevealAny(stepKey ?? contextKey) !== null
}
