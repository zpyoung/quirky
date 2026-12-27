import { describe, expect, it } from 'vitest'
import type { StoredCase } from '../dataset/case-store'
import type { Freeze } from '../dataset/family-partitions'
import type { HeldRecord } from '../work-evidence/work-evidence-store'
import { lineageIdsFor, withheldTraceCollections } from './trace-lineage'

function recordOf(
  id: string,
  changes: {
    sessionId?: string | null
    run?: string
    collection?: string
    task?: { set: string; arm: string; id: string; repetition: number } | null
  } = {}
): HeldRecord {
  const collection = changes.collection ?? `collection-${id}`
  // SAFETY: lineage reads only these fields; the rest of a held record is irrelevant here.
  return {
    id,
    run: { sessionId: changes.sessionId ?? null },
    task: changes.task ?? null,
    attempts: [
      {
        id: 'attempt-1',
        trace: { state: 'recorded', collection, run: changes.run ?? id, attempt: 'attempt-1' }
      }
    ]
  } as unknown as HeldRecord
}

const ids = (...live: string[]) => ({
  live: new Set(live),
  hidden: new Set(live.filter(() => false))
})

describe('withheldTraceCollections', () => {
  const joined = new Map([['session-joined', 'run-live-1']])

  it('withholds a collection one of its runs links to a hidden case', () => {
    const canary = recordOf('chat:session-canary', { run: 'canary-run', collection: 'col-canary' })
    const withheld = withheldTraceCollections([canary], new Map(), {
      live: new Set(),
      hidden: new Set(['run:canary-run'])
    })
    expect(withheld).toEqual(new Set(['col-canary']))
  })

  it('keeps a collection a development case names, and a uniquely joined live session', () => {
    const approved = recordOf('chat:session-approved', {
      run: 'approved-run',
      collection: 'col-approved'
    })
    const landed = recordOf('chat:session-joined', { collection: 'col-joined' })
    const withheld = withheldTraceCollections([approved, landed], joined, {
      live: new Set(['run:approved-run']),
      hidden: new Set()
    })
    expect(withheld).toEqual(new Set())
  })

  it('withholds unknown lineage instead of treating it as live', () => {
    const unknown = recordOf('chat:session-unknown', { collection: 'col-unknown' })
    const withheld = withheldTraceCollections([unknown], new Map(), ids())
    expect(withheld).toEqual(new Set(['col-unknown']))
  })

  it('does not let a hidden pipeline run carry its trace in through the join', () => {
    const landed = recordOf('chat:session-joined', { collection: 'col-joined' })
    const withheld = withheldTraceCollections([landed], joined, {
      live: new Set(['run:run-live-1']),
      hidden: new Set(['run:run-live-1'])
    })
    expect(withheld).toEqual(new Set(['col-joined']))
  })

  it('keeps a benchmark task a development case names', () => {
    const bench = recordOf('bench-1', {
      collection: 'col-bench',
      task: { set: 'suite', arm: 'development', id: 'task-1', repetition: 0 }
    })
    const withheld = withheldTraceCollections([bench], new Map(), {
      live: new Set(['task:suite:development:task-1']),
      hidden: new Set()
    })
    expect(withheld).toEqual(new Set())
  })
})

describe('lineageIdsFor', () => {
  const storedCase = (caseKey: string, family: string, run: string): StoredCase =>
    // SAFETY: lineage reads only caseKey, revision, facts.family, facts.repository and sources.
    ({
      caseKey,
      revision: 1,
      facts: {
        family,
        repository: 'shop/service',
        provenance: { sources: [{ kind: 'run', id: run, digest: null }] }
      }
    }) as unknown as StoredCase

  it('puts development sources on the live side and validation and holdout on the hidden side', () => {
    const freeze = {
      members: [
        { caseKey: 'case-dev', revision: 1, digest: 'd1', partition: 'development' },
        { caseKey: 'case-val', revision: 1, digest: 'd2', partition: 'validation' },
        { caseKey: 'case-hold', revision: 1, digest: 'd3', partition: 'holdout' }
      ]
    } as unknown as Freeze
    const datasets = {
      cases: {
        list: () => [
          storedCase('case-dev', 'fam-dev', 'run-dev'),
          storedCase('case-val', 'fam-val', 'run-val'),
          storedCase('case-hold', 'fam-hold', 'run-hold')
        ]
      },
      partitions: { list: () => [freeze] }
    }
    const lineage = lineageIdsFor(datasets)
    expect(lineage.live.has('run:run-dev')).toBe(true)
    expect(lineage.live.has('family:fam-dev')).toBe(true)
    expect(lineage.hidden.has('run:run-val')).toBe(true)
    expect(lineage.hidden.has('run:run-hold')).toBe(true)
    expect(lineage.hidden.has('case:case-hold')).toBe(true)
  })

  it('approves nothing without a freeze', () => {
    const lineage = lineageIdsFor({ cases: { list: () => [] }, partitions: { list: () => [] } })
    expect(lineage.live.size).toBe(0)
    expect(lineage.hidden.size).toBe(0)
  })

  it('resolves a missing pinned revision from the latest case revision', () => {
    const freeze = {
      members: [{ caseKey: 'case-hold', revision: 99, digest: 'd3', partition: 'holdout' }]
    } as unknown as Freeze
    const datasets = {
      cases: { list: () => [storedCase('case-hold', 'fam-hold', 'run-hold')] },
      partitions: { list: () => [freeze] }
    }
    const lineage = lineageIdsFor(datasets)
    expect(lineage.hidden.has('run:run-hold')).toBe(true)
    expect(lineage.hidden.has('family:fam-hold')).toBe(true)
    expect(lineage.live.size).toBe(0)
  })

  it('never approves a development member whose case cannot be resolved', () => {
    const freeze = {
      members: [{ caseKey: 'case-gone', revision: 3, digest: 'd9', partition: 'development' }]
    } as unknown as Freeze
    const lineage = lineageIdsFor({
      cases: { list: () => [] },
      partitions: { list: () => [freeze] }
    })
    expect(lineage.live.has('case:case-gone')).toBe(false)
    expect(lineage.hidden.has('case:case-gone')).toBe(true)
  })
})
