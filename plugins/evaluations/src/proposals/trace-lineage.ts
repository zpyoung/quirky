import type { StoredCase } from '../dataset/case-store'
import type { Freeze } from '../dataset/family-partitions'
import type { HeldRecord } from '../work-evidence/work-evidence-store'

/** Identifiers a frozen case stakes its partition on: itself, its family, and where it came from. */
export type LineageIds = { live: ReadonlySet<string>; hidden: ReadonlySet<string> }

/** No freeze read yet: nothing is approved, so only a live pipeline join can carry a trace. */
export const NO_LINEAGE: LineageIds = { live: new Set(), hidden: new Set() }

type Datasets = {
  cases: { list(): readonly StoredCase[] }
  partitions: { list(): readonly Freeze[] }
}

function sourceIds({ provenance, repository }: StoredCase['facts']): string[] {
  return provenance.sources.map(({ kind, id }) =>
    kind === 'issue' ? `issue:${repository}:${id}` : `${kind}:${id}`
  )
}

/** The newest freeze decides: development cases are approved sources, validation and holdout are not. */
export function lineageIdsFor({ cases, partitions }: Datasets): LineageIds {
  const live = new Set<string>()
  const hidden = new Set<string>()
  const [freeze] = partitions.list()
  if (freeze === undefined) {
    return { live, hidden }
  }
  const byRevision = new Map(
    cases.list().map((item) => [`${item.caseKey}@${item.revision}`, item] as const)
  )
  for (const member of freeze.members) {
    const found = byRevision.get(`${member.caseKey}@${member.revision}`)
    const ids = [
      `case:${member.caseKey}`,
      ...(found === undefined ? [] : [`family:${found.facts.family}`, ...sourceIds(found.facts)])
    ]
    const target = member.partition === 'development' ? live : hidden
    for (const id of ids) {
      target.add(id)
    }
  }
  return { live, hidden }
}

function recordIds(record: HeldRecord): string[] {
  const ids = [`record:${record.id}`]
  if (record.task !== null) {
    ids.push(`task:${record.task.set}:${record.task.arm}:${record.task.id}`)
  }
  for (const attempt of record.attempts) {
    if ('collection' in attempt.trace) {
      ids.push(`run:${attempt.trace.run}`)
    }
  }
  return ids
}

/**
 * Collections a proposer may not see. A record is live only when a live pipeline run uniquely
 * joins its session or a development case names it; a validation or holdout link, or no link at
 * all, withholds it. Unknown is never live, and hidden wins over live.
 */
export function withheldTraceCollections(
  records: readonly HeldRecord[],
  joinedRunOfSession: ReadonlyMap<string, string>,
  { live, hidden }: LineageIds
): ReadonlySet<string> {
  const withheld = new Set<string>()
  for (const record of records) {
    const ids = recordIds(record)
    const sessionId = record.run.sessionId
    const joinedRun = sessionId === null ? undefined : joinedRunOfSession.get(sessionId)
    const isHidden =
      ids.some((id) => hidden.has(id)) ||
      (joinedRun !== undefined && hidden.has(`run:${joinedRun}`))
    const isLive = !isHidden && (ids.some((id) => live.has(id)) || joinedRun !== undefined)
    if (isLive) {
      continue
    }
    for (const attempt of record.attempts) {
      if ('collection' in attempt.trace) {
        withheld.add(attempt.trace.collection)
      }
    }
  }
  return withheld
}
