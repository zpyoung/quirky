import type { StoredCase } from '../dataset/case-store'
import type { Freeze } from '../dataset/family-partitions'
import type { HeldRecord } from '../work-evidence/work-evidence-store'

/** Identifiers a frozen case stakes its partition on: itself, its family, and where it came from. */
export type LineageIds = { live: ReadonlySet<string>; hidden: ReadonlySet<string> }

/** No freeze read yet: nothing is approved, so only a live pipeline join can carry a trace. */
export const NO_LINEAGE: LineageIds = { live: new Set(), hidden: new Set() }

type Datasets = {
  cases: {
    list(): readonly StoredCase[]
    get(caseKey: string, revision?: number): StoredCase
  }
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
  const latestByKey = new Map(cases.list().map((item) => [item.caseKey, item] as const))
  const deny = (found: StoredCase): void => {
    hidden.add(`family:${found.facts.family}`)
    for (const id of sourceIds(found.facts)) {
      hidden.add(id)
    }
  }
  for (const member of freeze.members) {
    let exact: StoredCase | undefined
    try {
      exact = cases.get(member.caseKey, member.revision)
    } catch {
      exact = undefined
    }
    // Only the exact pinned revision with a matching digest may approve; anything else denies.
    const approved = exact !== undefined && exact.digest === member.digest ? exact : undefined
    const target = approved !== undefined && member.partition === 'development' ? live : hidden
    target.add(`case:${member.caseKey}`)
    if (approved !== undefined) {
      target.add(`family:${approved.facts.family}`)
      for (const id of sourceIds(approved.facts)) {
        target.add(id)
      }
    } else if (exact !== undefined) {
      deny(exact)
    }
    const latest = latestByKey.get(member.caseKey)
    if (latest !== undefined && latest.revision !== member.revision) {
      deny(latest)
    }
  }
  return { live, hidden }
}

/** Pipeline runs a hidden case names. Their whole task is contaminated, so callers drop the task. */
export function hiddenRunIdsOf({ hidden }: LineageIds): ReadonlySet<string> {
  return new Set(
    [...hidden].filter((id) => id.startsWith('run:')).map((id) => id.slice('run:'.length))
  )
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
 * all, withholds it, as does a run of a contaminated task. Unknown is never live, and hidden wins.
 */
export function withheldTraceCollections(
  records: readonly HeldRecord[],
  joinedRunOfSession: ReadonlyMap<string, string>,
  { live, hidden }: LineageIds,
  blockedRuns: ReadonlySet<string> = new Set()
): ReadonlySet<string> {
  const withheld = new Set<string>()
  for (const record of records) {
    const ids = recordIds(record)
    const sessionId = record.run.sessionId
    const joinedRun = sessionId === null ? undefined : joinedRunOfSession.get(sessionId)
    const isBlockedRun =
      (joinedRun !== undefined && blockedRuns.has(joinedRun)) ||
      ids.some((id) => id.startsWith('run:') && blockedRuns.has(id.slice('run:'.length)))
    const isHidden =
      ids.some((id) => hidden.has(id)) ||
      (joinedRun !== undefined && hidden.has(`run:${joinedRun}`))
    const isLive =
      !isHidden && !isBlockedRun && (ids.some((id) => live.has(id)) || joinedRun !== undefined)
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
