// What Mercury supervisors proposed and what became of it, as the host that applies proposals
// reports it to your desktop and phone: each plan or proposal, its items in order, the exact
// before-and-after you approved, and where the change landed. Negotiated by `mercury-changes.v1`.

import { z } from 'zod'

/** The host answers `mercuryChanges.*`. Clients show the history only where the host lists it. */
export const MERCURY_CHANGES_CAPABILITY = 'mercury-changes.v1' as const

export const MercuryChangesListParams = z
  .object({ limit: z.number().int().min(1).max(100).optional() })
  .strict()

export const MercuryChangesProposalParams = z.object({ proposalId: z.string().min(1) }).strict()

/** Where a change landed, so a client can open it: a bot, pipeline, automation or settings. */
export type MercuryChangeResource = { kind: string; id: string }

export type MercuryChangeItem = {
  proposalId: string
  /** The plan item's key; null for a proposal outside a plan. */
  key: string | null
  summary: string
  /** pending, approving, applied, rejected, expired, stale, refused, failed or skipped; a newer
   *  host may add values, which a client shows as they are. */
  status: string
  resource: MercuryChangeResource
  /** The exact change as it was shown for approval: lines starting `- ` were before, `+ ` after. */
  change: string[]
  /** Why it did not apply, or what to do next. */
  reason: string | null
  decidedAt: number | null
  retryOf: string | null
  restoreOf: string | null
  canRetry: boolean
  canRestore: boolean
}

export type MercuryChangeEntry = {
  /** The plan's id, or the proposal's for one outside a plan. */
  id: string
  kind: 'plan' | 'proposal'
  title: string
  status: string
  createdAt: number
  proposer: { role: 'avatar' | 'bot'; botId: string | null }
  items: MercuryChangeItem[]
  /** Resources a plan kept because they already existed. */
  kept: MercuryChangeResource[]
}

export type MercuryChangesListResult = { entries: MercuryChangeEntry[] }

/** The new proposal a retry or restore opened; it waits for your approval like any other. */
export type MercuryChangesActionResult = { proposalId: string }
