import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { structuredAgentSessionTurnUndoCaller } from '@/runtime/structured-agent-session-v1-chat-client'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { TurnUndoFlow, type TurnUndoStep } from '../../../../../shared/turn-undo-flow'

const SLOW_MS = 200

export type TurnUndoControls = Pick<TurnUndoFlow, 'start' | 'confirm' | 'again' | 'close'> & {
  step: TurnUndoStep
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
  const { start, confirm, again, close } = flow
  return { step, isSlow: slowStep === step, start, confirm, again, close }
}
