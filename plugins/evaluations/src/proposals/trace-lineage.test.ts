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
    const landed = recordOf('chat:session-joined', {
      sessionId: 'session-joined',
      collection: 'col-joined'
    })
    const withheld = withheldTraceCollections([approved, landed], joined, {
      live: new Set(['run:approved-run']),
      hidden: new Set()
    })
    expect(withheld).toEqual(new Set())
  })

  it('withholds unknown lineage instead of treating it as live', () => {
    const unknown = recordOf('chat:session-unknown', { collection: 'col-unknown' })
    const withheld = withheldTraceCollections([unknown], new Map(), {
      live: new Set(),
      hidden: new Set()
    })
    expect(withheld).toEqual(new Set(['col-unknown']))
  })

  it('does not let a hidden pipeline run carry its trace in through the join', () => {
    const landed = recordOf('chat:session-joined', {
      sessionId: 'session-joined',
      collection: 'col-joined'
    })
    const withheld = withheldTraceCollections([landed], joined, {
      live: new Set(['run:run-live-1']),
      hidden: new Set(['run:run-live-1'])
    })
    expect(withheld).toEqual(new Set(['col-joined']))
  })

  it('withholds a sibling trace whose run belongs to a contaminated task', () => {
    const sibling = recordOf('chat:session-sibling', {
      sessionId: 'session-sibling',
      run: 'run-sibling',
      collection: 'col-sibling'
    })
    const withheld = withheldTraceCollections(
      [sibling],
      new Map([['session-sibling', 'run-sibling']]),
      { live: new Set(['run:run-sibling']), hidden: new Set() },
      new Set(['run-hidden', 'run-sibling'])
    )
    expect(withheld).toEqual(new Set(['col-sibling']))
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
  const storedCase = (
    caseKey: string,
    family: string,
    run: string,
    revision = 1,
    digest = `digest-${caseKey}`
  ): StoredCase =>
    // SAFETY: lineage reads only caseKey, revision, digest, facts.family, facts.repository and sources.
    ({
      caseKey,
      revision,
      digest,
      facts: {
        family,
        repository: 'shop/service',
        provenance: { sources: [{ kind: 'run', id: run, digest: null }] }
      }
    }) as unknown as StoredCase

  const datasetsOf = (items: StoredCase[], freeze: Freeze) => ({
    cases: {
      list: () => items,
      get: (caseKey: string, revision?: number) => {
        const found = items.find((item) => item.caseKey === caseKey && item.revision === revision)
        if (found === undefined) {
          throw new Error('case_not_found')
        }
        return found
      }
    },
    partitions: { list: () => [freeze] }
  })

  it('puts development sources on the live side and validation and holdout on the hidden side', () => {
    const freeze = {
      members: [
        { caseKey: 'case-dev', revision: 1, digest: 'digest-case-dev', partition: 'development' },
        { caseKey: 'case-val', revision: 1, digest: 'digest-case-val', partition: 'validation' },
        { caseKey: 'case-hold', revision: 1, digest: 'digest-case-hold', partition: 'holdout' }
      ]
    } as unknown as Freeze
    const lineage = lineageIdsFor(
      datasetsOf(
        [
          storedCase('case-dev', 'fam-dev', 'run-dev'),
          storedCase('case-val', 'fam-val', 'run-val'),
          storedCase('case-hold', 'fam-hold', 'run-hold')
        ],
        freeze
      )
    )
    expect(lineage.live.has('run:run-dev')).toBe(true)
    expect(lineage.live.has('family:fam-dev')).toBe(true)
    expect(lineage.hidden.has('run:run-val')).toBe(true)
    expect(lineage.hidden.has('run:run-hold')).toBe(true)
    expect(lineage.hidden.has('case:case-hold')).toBe(true)
  })

  it('approves nothing without a freeze', () => {
    const lineage = lineageIdsFor({
      cases: {
        list: () => [],
        get: () => {
          throw new Error('case_not_found')
        }
      },
      partitions: { list: () => [] }
    })
    expect(lineage.live.size).toBe(0)
    expect(lineage.hidden.size).toBe(0)
  })

  it('denies from the latest revision when the pinned revision is missing', () => {
    const freeze = {
      members: [
        { caseKey: 'case-hold', revision: 99, digest: 'digest-case-hold', partition: 'holdout' }
      ]
    } as unknown as Freeze
    const lineage = lineageIdsFor(
      datasetsOf([storedCase('case-hold', 'fam-hold', 'run-hold')], freeze)
    )
    expect(lineage.hidden.has('run:run-hold')).toBe(true)
    expect(lineage.hidden.has('family:fam-hold')).toBe(true)
    expect(lineage.live.size).toBe(0)
  })

  it('never approves a development member whose case cannot be resolved', () => {
    const freeze = {
      members: [
        { caseKey: 'case-gone', revision: 3, digest: 'digest-case-gone', partition: 'development' }
      ]
    } as unknown as Freeze
    const lineage = lineageIdsFor(datasetsOf([], freeze))
    expect(lineage.live.has('case:case-gone')).toBe(false)
    expect(lineage.hidden.has('case:case-gone')).toBe(true)
  })

  it('never approves a pinned revision whose digest does not match', () => {
    const freeze = {
      members: [
        { caseKey: 'case-dev', revision: 1, digest: 'digest-other', partition: 'development' }
      ]
    } as unknown as Freeze
    const lineage = lineageIdsFor(
      datasetsOf([storedCase('case-dev', 'fam-dev', 'run-dev')], freeze)
    )
    expect(lineage.live.has('run:run-dev')).toBe(false)
    expect(lineage.hidden.has('run:run-dev')).toBe(true)
  })

  it('denies a canary a newer revision introduced past the approved freeze', () => {
    const pinned = storedCase('case-dev', 'fam-dev', 'run-safe', 1, 'digest-pinned')
    const newer = storedCase('case-dev', 'fam-dev', 'canary-run', 2, 'digest-newer')
    const freeze = {
      members: [
        { caseKey: 'case-dev', revision: 1, digest: 'digest-pinned', partition: 'development' }
      ]
    } as unknown as Freeze
    const lineage = lineageIdsFor(datasetsOf([pinned, newer], freeze))
    expect(lineage.live.has('run:run-safe')).toBe(true)
    expect(lineage.hidden.has('run:canary-run')).toBe(true)
    const canary = recordOf('chat:session-canary', { run: 'canary-run', collection: 'col-canary' })
    expect(withheldTraceCollections([canary], new Map(), lineage)).toEqual(new Set(['col-canary']))
    const safe = recordOf('chat:session-safe', { run: 'run-safe', collection: 'col-safe' })
    expect(withheldTraceCollections([safe], new Map(), lineage)).toEqual(new Set())
  })
})
