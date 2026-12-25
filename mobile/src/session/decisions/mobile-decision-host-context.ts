import { createContext } from 'react'
import type { ViewReplySurface } from '../../../../src/shared/view-spec/view-answer-phase'

/** The chat its decisions answer through. */
export type MobileDecisionHost = {
  /** Names the paired host and workspace, since two hosts can hold a chat with the same id. */
  hostKey: string
  sessionId: string
  surface: ViewReplySurface
}

/** Null where nothing can answer, which leaves every decision to be read. */
export const MobileDecisionHostContext = createContext<MobileDecisionHost | null>(null)
