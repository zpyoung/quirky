import {
  SEVERITY_VALUES,
  type LedgerEntry,
  type LensRoundRecord,
  type Severity
} from './pipeline-stage-kinds-types'

export function effectiveSeverity(entry: LedgerEntry): Severity {
  return entry.ruling?.effectiveSeverity ?? entry.finding.severity
}

/** Position in severity order, most severe first, so a lower rank is worse. */
export function severityRank(severity: Severity): number {
  return SEVERITY_VALUES.indexOf(severity)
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
