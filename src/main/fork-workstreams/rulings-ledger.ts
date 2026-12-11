import type {
  Finding,
  LedgerEntry,
  LedgerOrigin,
  LensRoundRecord,
  Ruling,
  Severity
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'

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

export function effectiveSeverity(entry: LedgerEntry): Severity {
  return entry.ruling?.effectiveSeverity ?? entry.finding.severity
}

/** A user veto reverses the orchestrator's call, so a vetoed entry counts as accepted. */
export function needsFixPacket(entry: LedgerEntry): boolean {
  return entry.ruling?.decision === 'accept' || entry.vetoedAt !== null
}

/**
 * Round in which a merged fix packet covered each finding id. The ledger has no fixed flag, so
 * fixedness is derived from packets: a finding re-reported after that round is open again.
 */
export function fixedFindingRounds(rounds: readonly LensRoundRecord[]): Map<string, number> {
  const fixed = new Map<string, number>()
  for (const round of rounds) {
    for (const packet of round.fixPackets) {
      if (packet.record.status !== 'merged') {
        continue
      }
      for (const findingId of packet.findingIds) {
        fixed.set(findingId, Math.max(fixed.get(findingId) ?? 0, round.round))
      }
    }
  }
  return fixed
}

/** Accepted (or vetoed) entries of a stage that no merged fix packet has closed since they were last seen. */
export function openAccepted(
  ledger: readonly LedgerEntry[],
  stageId: string,
  fixedAtRound: ReadonlyMap<string, number> = new Map()
): LedgerEntry[] {
  return ledger.filter((entry) => {
    if (entry.stageId !== stageId || !needsFixPacket(entry)) {
      return false
    }
    const fixedAt = fixedAtRound.get(entry.finding.id)
    return fixedAt === undefined || entry.lastSeenRound > fixedAt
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
