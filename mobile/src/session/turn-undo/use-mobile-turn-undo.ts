import { useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { TurnUndoCaller } from '../../../../src/shared/turn-undo-caller'
import { TurnUndoFlow, type TurnUndoStep } from '../../../../src/shared/turn-undo-flow'
import { MobileDecisionHostContext } from '../decisions/mobile-decision-host-context'

export type MobileTurnUndo = Pick<
  TurnUndoFlow,
  'start' | 'confirm' | 'again' | 'close' | 'getStep'
> & {
  step: TurnUndoStep
  /** False while the phone can't reach the computer that holds the files. */
  isOnline: boolean
  /** The chat's agent is running, and the computer undoes nothing until it stops. */
  isWorking: boolean
}

/** One turn's undo. It outlives a reconnect, so a press whose answer was lost can be asked about. */
export function useMobileTurnUndo(turnId: string): MobileTurnUndo {
  const host = useContext(MobileDecisionHostContext)
  const caller = host?.turnUndo ?? null
  const latest = useRef<TurnUndoCaller | null>(caller)
  useLayoutEffect(() => {
    latest.current = caller
  }, [caller])
  const flow = useMemo(() => new TurnUndoFlow(turnId, () => latest.current), [turnId])
  const step = useSyncExternalStore(flow.subscribe, flow.getStep)
  const { start, confirm, again, close } = flow
  return {
    step,
    isOnline: caller !== null,
    isWorking: host?.isWorking ?? false,
    start,
    confirm,
    again,
    close,
    getStep: flow.getStep
  }
}
