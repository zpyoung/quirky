import type { ViewInteractionState } from '../view-spec/view-interaction-types'

export type ViewInteractionReport = {
  status: ViewInteractionState['status']
  /** False while the decision is open but this host cannot take an answer to it. */
  answerable: boolean
}

/** Where a view stands. `interaction` is null for a view that asks for nothing. */
export type AgentSessionViewReport = {
  viewId: string
  version: number
  closed: boolean
  interaction: ViewInteractionReport | null
}

/** What open, update, patch and close answer. `replayed`: the operation id had already run, and
 *  this is its first answer, which later revisions may have moved past. Older hosts send only
 *  `viewId` and `version`, or `version`, or `ok`. */
export type AgentSessionViewReceipt = AgentSessionViewReport & { replayed: boolean }
export type AgentSessionViewCloseResult = AgentSessionViewReceipt & { ok: true }
export type AgentSessionViewGetResult = AgentSessionViewReport & { spec: unknown }
