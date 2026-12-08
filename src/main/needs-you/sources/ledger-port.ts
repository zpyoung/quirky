import type { NeedsYouResolution } from '../../../shared/needs-you/needs-you-types'
import { getNeedsYouLedger, type NeedsYouLedger } from '../needs-you-ledger'

/** What a source needs of the ledger: record an item, end it, and read what is open or recent. */
export type NeedsYouLedgerPort = Pick<
  NeedsYouLedger,
  'record' | 'resolve' | 'resolveWhere' | 'snapshot' | 'recent'
>

/** This host's ledger as a source reads it; null until startup builds one. */
export type NeedsYouLedgerReader = () => NeedsYouLedgerPort | null

export const readHostLedger: NeedsYouLedgerReader = getNeedsYouLedger

/** How an item ended, before the moment is known. */
export type NeedsYouResolutionDraft = Omit<NeedsYouResolution, 'at'>

export function stamped(draft: NeedsYouResolutionDraft, now: () => number): NeedsYouResolution {
  return { ...draft, at: now() }
}
