export type LiaisonSummaryReason = 'first-report' | 'report' | 'milestone' | 'asked'

/** The reasons a caller may name; `first-report` is only ever assigned by the service. */
export type LiaisonSummaryCallerReason = Exclude<LiaisonSummaryReason, 'first-report'>

export type LiaisonSummaryPart = 'whereThingsStand' | 'next' | 'risks'

/** One stored rewrite of the liaison's three-part summary. */
export type LiaisonSummaryVersion = {
  /** 1-based and strictly increasing per workstream; never reused after the cap drops old versions. */
  version: number
  whereThingsStand: string
  next: string
  /** Empty means no risks. */
  risks: string
  reason: LiaisonSummaryReason
  /** ISO-8601 from the owning host's clock. */
  writtenAt: string
}

export type LiaisonSummaryStamp =
  | { kind: 'none' }
  | { kind: 'fresh'; writtenAt: string }
  | { kind: 'behind'; writtenAt: string }
  | { kind: 'stale'; writtenAt: string }
