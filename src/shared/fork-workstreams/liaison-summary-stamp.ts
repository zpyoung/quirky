import type {
  LiaisonSummaryPart,
  LiaisonSummaryStamp,
  LiaisonSummaryVersion
} from './liaison-summary-types'

const SUMMARY_PARTS = [
  'whereThingsStand',
  'next',
  'risks'
] as const satisfies readonly LiaisonSummaryPart[]

/**
 * How far to trust the newest summary: stale while the liaison is down (which wins over behind),
 * behind when an orchestrator report is newer than the summary, else fresh.
 */
export function summaryStamp(input: {
  latest: LiaisonSummaryVersion | null
  lastOrchestratorReportAt: string | null
  liaisonRunning: boolean
}): LiaisonSummaryStamp {
  const { latest, lastOrchestratorReportAt, liaisonRunning } = input
  if (latest === null) {
    return { kind: 'none' }
  }
  if (!liaisonRunning) {
    return { kind: 'stale', writtenAt: latest.writtenAt }
  }
  if (
    lastOrchestratorReportAt !== null &&
    Date.parse(lastOrchestratorReportAt) > Date.parse(latest.writtenAt)
  ) {
    return { kind: 'behind', writtenAt: latest.writtenAt }
  }
  return { kind: 'fresh', writtenAt: latest.writtenAt }
}

/**
 * The parts of the newest version that differ from the newest version the user has already seen.
 * With no retained version at or below `seenVersion` (nothing seen, or the cap dropped it), every
 * non-empty part counts as changed.
 */
export function changedSummaryParts(
  versions: readonly LiaisonSummaryVersion[],
  seenVersion: number
): LiaisonSummaryPart[] {
  const latest = versions.at(-1)
  if (latest === undefined || latest.version <= seenVersion) {
    return []
  }
  const baseline = versions.findLast((entry) => entry.version <= seenVersion)
  if (baseline === undefined) {
    return SUMMARY_PARTS.filter((part) => latest[part] !== '')
  }
  return SUMMARY_PARTS.filter((part) => latest[part] !== baseline[part])
}
