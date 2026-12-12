import type {
  Finding,
  LedgerEntry,
  LedgerOrigin,
  Ruling
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'

export {
  effectiveSeverity,
  fixedFindingRounds,
  needsFixPacket,
  openAccepted,
  severityRank
} from '../../shared/fork-workstreams/rulings-ledger-state'

type LedgerHolder = Pick<Workstream, 'rulingsLedger'>

/** Ledger entries of the workstream, optionally narrowed to one stage. */
export function ledgerEntriesFor(ws: LedgerHolder, stageId?: string): LedgerEntry[] {
  const ledger = ws.rulingsLedger ?? []
  return stageId === undefined ? [...ledger] : ledger.filter((entry) => entry.stageId === stageId)
}

/** Rejected entries across every stage, with their original finding ids, for lens briefs. */
export function dismissedFor(ws: LedgerHolder): LedgerEntry[] {
  return (ws.rulingsLedger ?? []).filter((entry) => entry.ruling?.decision === 'reject')
}

/**
 * Folds a round's findings into the ledger by finding id: a re-reported id refreshes the finding
 * and its seen-rounds and keeps its ruling; a new id is appended unruled.
 */
export function mergeFindings(
  ledger: readonly LedgerEntry[],
  stageId: string,
  origin: LedgerOrigin,
  round: number,
  findings: readonly Finding[]
): LedgerEntry[] {
  const next = ledger.map((entry) => ({ ...entry }))
  for (const finding of findings) {
    const existing = next.find((entry) => entry.finding.id === finding.id)
    if (existing) {
      existing.finding = finding
      existing.lastSeenRound = Math.max(existing.lastSeenRound, round)
      if (!existing.seenInRounds.includes(round)) {
        existing.seenInRounds = [...existing.seenInRounds, round]
      }
      continue
    }
    next.push({
      finding,
      ruling: null,
      stageId,
      origin,
      firstRound: round,
      lastSeenRound: round,
      seenInRounds: [round],
      vetoedAt: null
    })
  }
  return next
}

/** Stamps each ruling onto its entry, with `by` and `at` set by the engine rather than the submitter. */
export function applyRulings(
  ledger: readonly LedgerEntry[],
  rulings: readonly Ruling[],
  by: string,
  at: string
): LedgerEntry[] {
  const byFindingId = new Map(rulings.map((ruling) => [ruling.findingId, ruling]))
  return ledger.map((entry) => {
    const ruling = byFindingId.get(entry.finding.id)
    return ruling ? { ...entry, ruling: { ...ruling, by, at } } : entry
  })
}

/** Marks the entry vetoed; its follow-up packet request is the vetoed entry with no packet yet. */
export function vetoRuling(
  ledger: readonly LedgerEntry[],
  findingId: string,
  at: string
): LedgerEntry[] {
  return ledger.map((entry) =>
    entry.finding.id === findingId ? { ...entry, vetoedAt: at } : entry
  )
}
