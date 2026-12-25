import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { structuredAgentSessionTurnUndoCaller } from '@/runtime/structured-agent-session-v1-chat-client'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { TurnUndoFlow, type TurnUndoStep } from '../../../../../shared/turn-undo-flow'

const SLOW_MS = 200

export type TurnUndoControls = Pick<TurnUndoFlow, 'confirm' | 'again' | 'close'> & {
  step: TurnUndoStep
  /** `pressed` gets the focus back once the dialog closes. */
  start: (paths: string[] | undefined, pressed: HTMLElement) => void
  returnFocus: () => void
  /** The step has taken long enough to say so. */
  isSlow: boolean
}

export function useTurnUndo(
  target: RuntimeClientTarget,
  sessionId: string,
  turnId: string
): TurnUndoControls {
  const flow = useMemo(() => {
    const caller = structuredAgentSessionTurnUndoCaller(target, sessionId)
    return new TurnUndoFlow(turnId, () => caller)
  }, [sessionId, target, turnId])
  const step = useSyncExternalStore(flow.subscribe, flow.getStep)
  const [slowStep, setSlowStep] = useState<TurnUndoStep | null>(null)
  useEffect(() => {
    if (step.at !== 'checking' && step.at !== 'undoing') {
      return
    }
    const timer = setTimeout(() => setSlowStep(step), SLOW_MS)
    return () => clearTimeout(timer)
  }, [step])
  const pressedButton = useRef<HTMLElement | null>(null)
  const start = useCallback(
    (paths: string[] | undefined, pressed: HTMLElement) => {
      pressedButton.current = pressed
      flow.start(paths)
    },
    [flow]
  )
  const returnFocus = useCallback(() => pressedButton.current?.focus({ preventScroll: true }), [])
  const { confirm, again, close } = flow
  return { step, isSlow: slowStep === step, start, returnFocus, confirm, again, close }
}
