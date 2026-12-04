import { describe, expect, it } from 'vitest'
import type { LiaisonSummaryVersion } from './liaison-summary-types'
import { changedSummaryParts, summaryStamp } from './liaison-summary-stamp'

function version(
  number: number,
  overrides: Partial<LiaisonSummaryVersion> = {}
): LiaisonSummaryVersion {
  return {
    version: number,
    whereThingsStand: 'API in review',
    next: 'Merge the API PR',
    risks: '',
    reason: 'report',
    writtenAt: '2026-12-03T10:15:00.000Z',
    ...overrides
  }
}

describe('summaryStamp', () => {
  const latest = version(2)

  it('is none without any version, even when the liaison is stopped', () => {
    expect(
      summaryStamp({ latest: null, lastOrchestratorReportAt: null, liaisonRunning: false })
    ).toEqual({ kind: 'none' })
  })

  it('is fresh when the liaison runs and no report is newer', () => {
    expect(summaryStamp({ latest, lastOrchestratorReportAt: null, liaisonRunning: true })).toEqual({
      kind: 'fresh',
      writtenAt: latest.writtenAt
    })
    expect(
      summaryStamp({
        latest,
        lastOrchestratorReportAt: latest.writtenAt,
        liaisonRunning: true
      })
    ).toEqual({ kind: 'fresh', writtenAt: latest.writtenAt })
  })

  it('is behind when a report arrived after the summary was written', () => {
    expect(
      summaryStamp({
        latest,
        lastOrchestratorReportAt: '2026-12-03T12:20:00.000Z',
        liaisonRunning: true
      })
    ).toEqual({ kind: 'behind', writtenAt: latest.writtenAt })
  })

  it('is stale when the liaison is not running, ahead of behind', () => {
    expect(summaryStamp({ latest, lastOrchestratorReportAt: null, liaisonRunning: false })).toEqual(
      { kind: 'stale', writtenAt: latest.writtenAt }
    )
    expect(
      summaryStamp({
        latest,
        lastOrchestratorReportAt: '2026-12-03T12:20:00.000Z',
        liaisonRunning: false
      })
    ).toEqual({ kind: 'stale', writtenAt: latest.writtenAt })
  })
})

describe('changedSummaryParts', () => {
  it('is empty without versions', () => {
    expect(changedSummaryParts([], 0)).toEqual([])
  })

  it('lists every non-empty part when nothing has been seen', () => {
    expect(changedSummaryParts([version(1)], 0)).toEqual(['whereThingsStand', 'next'])
    expect(changedSummaryParts([version(1, { risks: 'Flaky reconnect' })], 0)).toEqual([
      'whereThingsStand',
      'next',
      'risks'
    ])
  })

  it('is empty when the seen version is the latest or newer', () => {
    const versions = [version(1), version(2, { next: 'Ship it' })]
    expect(changedSummaryParts(versions, 2)).toEqual([])
    expect(changedSummaryParts(versions, 9)).toEqual([])
  })

  it('compares the latest against the seen version', () => {
    const versions = [
      version(1),
      version(2, { risks: 'Ordering untested' }),
      version(3, {
        whereThingsStand: 'API merged',
        next: 'Open the UI PR',
        risks: 'Ordering untested'
      })
    ]
    expect(changedSummaryParts(versions, 2)).toEqual(['whereThingsStand', 'next'])
  })

  it('compares against the newest retained version at or below an older seen version', () => {
    const versions = [version(1), version(3), version(4, { next: 'Ship it' })]
    expect(changedSummaryParts(versions, 2)).toEqual(['next'])
  })

  it('counts a cleared risk as a change', () => {
    const versions = [version(1, { risks: 'Ordering untested' }), version(2, { risks: '' })]
    expect(changedSummaryParts(versions, 1)).toEqual(['risks'])
  })

  it('treats a seen version the cap dropped as nothing seen', () => {
    const versions = [version(10), version(11, { risks: 'New risk' })]
    expect(changedSummaryParts(versions, 4)).toEqual(['whereThingsStand', 'next', 'risks'])
  })
})
