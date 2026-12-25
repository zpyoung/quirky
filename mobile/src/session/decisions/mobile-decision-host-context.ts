import { createContext } from 'react'
import type { TurnUndoCaller } from '../../../../src/shared/turn-undo-caller'
import type { ViewReplySurface } from '../../../../src/shared/view-spec/view-answer-phase'

/** The chat its decisions answer through, and its turns' edits are undone through. */
export type MobileDecisionHost = {
  /** Names the paired host and workspace, since two hosts can hold a chat with the same id. */
  hostKey: string
  sessionId: string
  surface: ViewReplySurface
  /** Null while the phone can't reach the chat's computer. */
  turnUndo: TurnUndoCaller | null
  /** The chat's agent is running, and may still change files. */
  isWorking: boolean
}

/** Null where nothing can answer, which leaves every decision to be read. */
export const MobileDecisionHostContext = createContext<MobileDecisionHost | null>(null)
