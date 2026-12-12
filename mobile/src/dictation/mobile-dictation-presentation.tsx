import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import type { MobileDictationMeter } from '../hooks/mobile-dictation-meter'
import type { UseMobileDictationResult } from '../hooks/mobile-dictation-session-state'
import {
  MobileDictationClearanceContext,
  MobileDictationHostContext,
  MobileDictationPillContext,
  useMobileDictationHost,
  type MobileDictationHost,
  type MobileDictationPill
} from './mobile-dictation-host-context'

/**
 * Shared presentation state between the page root and the session route that owns capture.
 *
 * The heavy host (speech RPC, audio capture) stays mounted by the session route, so no other
 * page closure reaches it. What crosses to the root is only its presentation: the host and pill
 * values the bridge publishes, which the root re-provides so the floating pill renders above
 * every route while the session screen stays mounted underneath in the stack. With no session
 * host registered the root answers an idle dictation and no pill, which is what a route that
 * cannot start dictation needs.
 */
type MobileDictationPresentationEntry = {
  readonly host: MobileDictationHost
  readonly pill: MobileDictationPill
  readonly setClearance: ((id: symbol, height: number) => void) | null
}

type MobileDictationPresentation = {
  readonly register: (entry: MobileDictationPresentationEntry) => () => void
}

const MobileDictationPresentationContext = createContext<MobileDictationPresentation | null>(null)

const IDLE_METER_SNAPSHOT = { level: 0, isSpeaking: false, isClipping: false, startedAt: 0 }
const IDLE_METER: MobileDictationMeter = {
  subscribe: () => () => undefined,
  getSnapshot: () => IDLE_METER_SNAPSHOT,
  start: () => undefined,
  push: () => undefined,
  stop: () => undefined,
  lastSpeechAt: () => 0
}

const idleDictationAction = async (): Promise<void> => undefined
const IDLE_DICTATION: UseMobileDictationResult = {
  status: 'idle',
  isStarting: false,
  isRecording: false,
  isProcessing: false,
  transcriptSoFar: '',
  error: null,
  failure: null,
  engine: null,
  start: idleDictationAction,
  stop: idleDictationAction,
  retry: idleDictationAction,
  cancel: idleDictationAction,
  meter: IDLE_METER
}

export function MobileDictationPresentationProvider({ children }: { children: ReactNode }) {
  const entryRef = useRef<MobileDictationPresentationEntry | null>(null)
  const listenersRef = useRef(new Set<() => void>())
  const subscribe = useCallback((listener: () => void) => {
    listenersRef.current.add(listener)
    return () => {
      listenersRef.current.delete(listener)
    }
  }, [])
  const getEntry = useCallback(() => entryRef.current, [])
  const entry = useSyncExternalStore(subscribe, getEntry)
  const register = useCallback((next: MobileDictationPresentationEntry) => {
    entryRef.current = next
    for (const listener of listenersRef.current) {
      listener()
    }
    return () => {
      if (entryRef.current === next) {
        entryRef.current = null
        for (const listener of listenersRef.current) {
          listener()
        }
      }
    }
  }, [])
  const presentation = useMemo<MobileDictationPresentation>(() => ({ register }), [register])
  const host = useMemo<MobileDictationHost>(
    () => ({
      owner: entry?.host.owner ?? null,
      start: async (owner) => {
        if (entry) {
          await entry.host.start(owner)
        }
      },
      stop: () => entry?.host.stop(),
      announce: (message) => entry?.host.announce(message),
      attach: (screen) => (entry ? entry.host.attach(screen) : () => undefined),
      refresh: () => entry?.host.refresh(),
      subscribe: (listener) => (entry ? entry.host.subscribe(listener) : () => undefined),
      getDictation: () => (entry ? entry.host.getDictation() : IDLE_DICTATION),
      getIdleDictation: () => (entry ? entry.host.getIdleDictation() : IDLE_DICTATION),
      getUnderway: () => entry?.host.getUnderway() ?? false
    }),
    [entry]
  )
  const setClearance = useCallback((id: symbol, height: number) => {
    entryRef.current?.setClearance?.(id, height)
  }, [])
  return (
    <MobileDictationPresentationContext.Provider value={presentation}>
      <MobileDictationClearanceContext.Provider value={setClearance}>
        <MobileDictationHostContext.Provider value={host}>
          <MobileDictationPillContext.Provider value={entry?.pill ?? null}>
            {children}
          </MobileDictationPillContext.Provider>
        </MobileDictationHostContext.Provider>
      </MobileDictationClearanceContext.Provider>
    </MobileDictationPresentationContext.Provider>
  )
}

/** Inside the session route's real host: publishes its host and pill to the root presentation. */
export function MobileDictationPresentationBridge(): null {
  const presentation = useContext(MobileDictationPresentationContext)
  const host = useMobileDictationHost()
  const pill = useContext(MobileDictationPillContext)
  const setClearance = useContext(MobileDictationClearanceContext)
  useLayoutEffect(() => {
    if (!presentation || !pill) {
      return
    }
    return presentation.register({ host, pill, setClearance })
  }, [presentation, host, pill, setClearance])
  return null
}
