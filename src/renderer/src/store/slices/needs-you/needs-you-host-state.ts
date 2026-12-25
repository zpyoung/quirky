import type { ExecutionHostId } from '../../../../../shared/execution-host'
import type { NeedsYouItem } from '../../../../../shared/needs-you/needs-you-types'
import type { AskCardModel } from '../fork-ask-question-tool/asks'

/** A host as the Needs you panel names it: this app's own host, or a paired server. */
export type NeedsYouHostRef = {
  /** `local`, or `runtime:<environmentId>`; the same spelling workspaces use for `hostId`. */
  hostKey: ExecutionHostId
  /** Null for this app's own host. */
  environmentId: string | null
  label: string
}

/**
 * What this window knows about one host's list.
 * - `ledger`: the host keeps a Needs you ledger and `items` are its open items.
 * - `older-version`: no ledger; `items` stand in for its pending asks, answered through `ask.answer`.
 * - `no-contact`: nothing is known; its items are hidden and uncounted.
 */
export type NeedsYouHostState = NeedsYouHostRef &
  (
    | {
        mode: 'ledger'
        items: readonly NeedsYouItem[]
        waitingWorktreeIds: ReadonlySet<string>
        /** Rises when an ended item may have changed, which `items` alone cannot show. */
        endedRevision: number
      }
    | {
        mode: 'older-version'
        version: string | null
        items: readonly NeedsYouItem[]
        asksById: ReadonlyMap<string, AskCardModel>
      }
    | { mode: 'no-contact'; lastContactAt: number | null }
  )
