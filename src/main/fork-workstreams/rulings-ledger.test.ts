import { describe, expect, it } from 'vitest'
import type {
  Finding,
  LedgerEntry,
  LensRoundRecord,
  Ruling
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import {
  applyRulings,
  dismissedFor,
  effectiveSeverity,
  fixedFindingRounds,
  ledgerEntriesFor,
  mergeFindings,
  openAccepted,
  vetoRuling
} from './rulings-ledger'

function finding(id: string, overrides: Partial<Finding> = {}): Finding {
  return {
    id,
    lensId: 'correctness',
    title: `Finding ${id}`,
    detail: 'detail',
    severity: 'MEDIUM',
    confidence: 'HIGH',
    category: 'logic',
    location: 'src/a.ts:1',
    evidence: [],
    ...overrides
  }
}

function ruling(findingId: string, overrides: Partial<Ruling> = {}): Ruling {
  return {
    findingId,
    decision: 'accept',
    effectiveSeverity: null,
    reason: 'real',
    by: 'orchestrator',
    at: '2026-12-11T00:00:00.000Z',
    ...overrides
  }
}

function entry(id: string, overrides: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    finding: finding(id),
    ruling: null,
    stageId: 'review',
    origin: 'review',
    firstRound: 1,
    lastSeenRound: 1,
    seenInRounds: [1],
    vetoedAt: null,
    ...overrides
  }
}

function roundWithPacket(round: number, findingIds: string[], status: 'merged' | 'stopped') {
  const record: LensRoundRecord = {
    round,
    mode: 'full',
    rangeBase: 'a',
    rangeHead: 'b',
    lenses: {},
    rulingsComplete: true,
    fixPackets: [
      {
        id: 'p1',
        findingIds,
        scopeFiles: ['src/a.ts'],
        acceptance: [],
        brief: 'fix',
        memberKey: 'm',
        record: {
          status,
          attempt: 1,
          base: null,
          headAtDispatch: null,
          worktreePath: null,
          branch: null,
          sessionId: null,
          treeHash: null,
          commit: null,
          mergeCommit: null,
          heldBy: [],
          stopReason: null,
          reworkRulings: [],
          waitingForSlotSince: null,
          degraded: null
        }
      }
    ]
  }
  return record
}

describe('mergeFindings', () => {
  it('appends new ids unruled with their first round', () => {
    const merged = mergeFindings([], 'review', 'review', 2, [finding('C1'), finding('C2')])
    expect(merged.map((e) => e.finding.id)).toEqual(['C1', 'C2'])
    expect(merged[0]).toMatchObject({
      ruling: null,
      stageId: 'review',
      origin: 'review',
      firstRound: 2,
      lastSeenRound: 2,
      seenInRounds: [2],
      vetoedAt: null
    })
  })

  it('updates a re-reported id instead of duplicating it, keeping its ruling', () => {
    const ruled = entry('C1', { ruling: ruling('C1') })
    const merged = mergeFindings([ruled], 'review', 'review', 2, [
      finding('C1', { title: 'Reworded' })
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({
      lastSeenRound: 2,
      seenInRounds: [1, 2],
      firstRound: 1,
      ruling: ruling('C1')
    })
    expect(merged[0]!.finding.title).toBe('Reworded')
  })

  it('does not repeat a round already recorded, and matches ids across stages', () => {
    const fromCheckpoint = entry('C1', { stageId: 'graph', origin: 'checkpoint' })
    const merged = mergeFindings([fromCheckpoint], 'review', 'review', 1, [
      finding('C1'),
      finding('C1')
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.seenInRounds).toEqual([1])
    expect(merged[0]!.stageId).toBe('graph')
  })

  it('leaves the input ledger untouched', () => {
    const ledger = [entry('C1')]
    mergeFindings(ledger, 'review', 'review', 2, [finding('C1'), finding('C2')])
    expect(ledger).toHaveLength(1)
    expect(ledger[0]!.seenInRounds).toEqual([1])
  })
})

describe('applyRulings', () => {
  it('stamps by and at from the engine, not the submitted ruling', () => {
    const applied = applyRulings(
      [entry('C1'), entry('C2')],
      [ruling('C1', { by: 'spoofed' })],
      'orchestrator',
      'T1'
    )
    expect(applied[0]!.ruling).toMatchObject({ findingId: 'C1', by: 'orchestrator', at: 'T1' })
    expect(applied[1]!.ruling).toBeNull()
  })
})

describe('effectiveSeverity', () => {
  it('prefers the ruling override and falls back to the finding severity', () => {
    const base = entry('C1', { finding: finding('C1', { severity: 'HIGH' }) })
    expect(effectiveSeverity(base)).toBe('HIGH')
    const ruled = { ...base, ruling: ruling('C1', { effectiveSeverity: 'LOW' }) }
    expect(effectiveSeverity(ruled)).toBe('LOW')
    const unchanged = { ...base, ruling: ruling('C1') }
    expect(effectiveSeverity(unchanged)).toBe('HIGH')
  })
})

describe('ledger reads', () => {
  const ledger = [
    entry('C1', { ruling: ruling('C1', { decision: 'reject', reason: 'by design' }) }),
    entry('C2', { ruling: ruling('C2'), stageId: 'graph', origin: 'checkpoint' }),
    entry('C3')
  ]
  const ws = { rulingsLedger: ledger }

  it('ledgerEntriesFor narrows by stage and returns everything without one', () => {
    expect(ledgerEntriesFor(ws)).toHaveLength(3)
    expect(ledgerEntriesFor(ws, 'graph').map((e) => e.finding.id)).toEqual(['C2'])
    expect(ledgerEntriesFor({})).toEqual([])
  })

  it('dismissedFor returns rejected entries across stages with original ids', () => {
    const dismissed = dismissedFor(ws)
    expect(dismissed.map((e) => e.finding.id)).toEqual(['C1'])
    expect(dismissed[0]!.ruling?.reason).toBe('by design')
  })
})

describe('openAccepted', () => {
  it('returns accepted entries of the stage only', () => {
    const ledger = [
      entry('C1', { ruling: ruling('C1') }),
      entry('C2', { ruling: ruling('C2', { decision: 'reject' }) }),
      entry('C3'),
      entry('C4', { ruling: ruling('C4'), stageId: 'graph' })
    ]
    expect(openAccepted(ledger, 'review').map((e) => e.finding.id)).toEqual(['C1'])
  })

  it('treats a vetoed rejection as open accepted', () => {
    const vetoed = entry('C1', { ruling: ruling('C1', { decision: 'reject' }), vetoedAt: 'T' })
    expect(openAccepted([vetoed], 'review')).toHaveLength(1)
  })

  it('drops entries a merged fix packet covered unless they were seen again afterwards', () => {
    const fixed = fixedFindingRounds([
      roundWithPacket(1, ['C1', 'C2'], 'merged'),
      roundWithPacket(2, ['C3'], 'stopped')
    ])
    expect([...fixed]).toEqual([
      ['C1', 1],
      ['C2', 1]
    ])
    const ledger = [
      entry('C1', { ruling: ruling('C1') }),
      entry('C2', { ruling: ruling('C2'), lastSeenRound: 2, seenInRounds: [1, 2] }),
      entry('C3', { ruling: ruling('C3') })
    ]
    expect(openAccepted(ledger, 'review', fixed).map((e) => e.finding.id)).toEqual(['C2', 'C3'])
  })
})

describe('vetoRuling', () => {
  it('sets vetoedAt on the named entry only', () => {
    const ledger = [entry('C1', { ruling: ruling('C1') }), entry('C2', { ruling: ruling('C2') })]
    const vetoed = vetoRuling(ledger, 'C2', 'T9')
    expect(vetoed.map((e) => e.vetoedAt)).toEqual([null, 'T9'])
    expect(ledger[1]!.vetoedAt).toBeNull()
  })
})
