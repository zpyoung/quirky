import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { workEvidenceFile as readableFile } from '../../../plugins/evaluations/src/work-evidence/work-record'
import { workEvidenceRecord } from '../../../src/shared/plugins/work-evidence'
import { DeliveryOutcomeFixture } from '../../../plugins/evaluations/src/contracts/delivery-outcome-fixture'
import { WorkEvidenceHostFixture } from '../../../plugins/evaluations/src/contracts/work-evidence-host-fixture'
import { canonicalDigest } from '../../../plugins/evaluations/src/evidence/canonical-digest'
import {
  TASKS,
  assembleArm,
  assembleRunRecords,
  notRun,
  timedOut,
  verdict,
  verified
} from './assembled-run-records.mjs'
import { readBaselineExport, sealBaseline } from './baseline-export-v1.ts'
import { workEvidenceFile } from './export-work-evidence.mjs'
import { readJson } from './json-file.mjs'
import { withoutContent } from './redacted-baseline.mjs'
import { recordDigestFor, recordIdFor } from './run-records-v1.ts'

const repaired = verified({
  firstPass: verdict({ acceptance: 0 }),
  interventions: { followUps: 1, humanRequests: 0 }
})

/** A baseline of two attempts in each of two arms. The first of them can be withheld. */
function baseline({ withholdsFirst = false } = {}) {
  const { corpus, run, arms, records } = assembleRunRecords([
    assembleArm('stock', 'control', (taskId) => (taskId === 'first' ? repaired : timedOut)),
    assembleArm('missing', 'comparator', () => notRun('unavailable', 'binary-missing'))
  ])
  const [first, ...rest] = records
  const sealed = sealBaseline({
    corpus,
    run,
    arms,
    records: withholdsFirst ? rest : records,
    withheld: {
      arms: [],
      records: withholdsFirst ? [withoutContent(first, 'held-out-answer')] : []
    }
  })
  expect(readBaselineExport(sealed)).toMatchObject({ ok: true })
  return sealed
}

const recordsOf = (value) => {
  const file = workEvidenceFile([value])
  expect(readableFile.parse(file)).toEqual(file)
  return file.records.map((record) => workEvidenceRecord.parse(record))
}

describe('the attempts of a baseline as work evidence', () => {
  it('keeps every planned attempt, with a first result apart from the last', () => {
    const [first, second, ...others] = recordsOf(baseline())
    expect(others).toHaveLength(TASKS.length)
    expect(first.claims.first.standings).toContainEqual({
      check: 'verified',
      status: 'failed',
      reason: null
    })
    expect(first.claims.newest.standings.every(({ status }) => status === 'passed')).toBe(true)
    expect(first.interventions).toBe(1)
    expect(second).toMatchObject({
      attempts: [{ end: 'timed-out', spend: { prices: [{ micros: 500_000 }], unpriced: 1 } }],
      claims: { newest: null }
    })
    for (const { attempts } of others) {
      expect(attempts).toMatchObject([{ end: 'unavailable', spend: { unknown: 'not_reported' } }])
    }
  })

  it('names a withheld attempt and calls everything else about it unknown', () => {
    const records = recordsOf(baseline({ withholdsFirst: true }))
    expect(records).toHaveLength(4)
    const withheld = records.at(-1)
    expect(withheld).toMatchObject({
      task: { repetition: 1 },
      attempts: [{ end: 'completed', spend: { unknown: 'withheld' } }],
      claims: { count: { unknown: 'withheld' }, newest: { unknown: 'withheld' } },
      interventions: { unknown: 'withheld' },
      elapsedMs: { unknown: 'withheld' }
    })
    expect(withheld.task).toEqual(recordsOf(baseline())[0].task)
  })

  it('refuses a baseline that was changed after its export', () => {
    const changed = baseline()
    changed.records[0].cost.micros = '1'
    expect(() => workEvidenceFile([changed])).toThrow('cannot be used')
  })
  it('counts a baseline given twice once', () => {
    const file = workEvidenceFile([baseline(), baseline()])
    expect(file.records).toHaveLength(4)
    expect(new Set(file.records.map(({ id }) => id)).size).toBe(4)
  })

  it('keeps the full copy of an attempt first given withheld', () => {
    const file = workEvidenceFile([baseline({ withholdsFirst: true }), baseline()])
    expect(file.records).toHaveLength(4)
    expect(file.records.every(({ attempts }) => attempts[0].spend.unknown !== 'withheld')).toBe(
      true
    )
  })

  it('refuses two baselines that give one attempt another result', () => {
    const { corpus, run, arms, records } = assembleRunRecords([
      assembleArm('stock', 'control', (taskId) => (taskId === 'first' ? verified() : timedOut)),
      assembleArm('missing', 'comparator', () => notRun('unavailable', 'binary-missing'))
    ])
    const other = sealBaseline({ corpus, run, arms, records, withheld: { arms: [], records: [] } })
    expect(readBaselineExport(other)).toMatchObject({ ok: true })
    expect(() => workEvidenceFile([baseline(), other])).toThrow('cannot be imported')
  })
  const storedBaseline = () =>
    readJson(path.join(import.meta.dirname, 'fixtures', 'pipeline-exercise', 'baseline.json'))

  it('keeps an attempt withheld in its own run withheld even when another run disclosed its configuration', () => {
    const retargeted = (base, runId) => {
      const value = JSON.parse(JSON.stringify(base))
      const records = value.records.map((record) => {
        const recordId = recordIdFor(runId, record)
        return { ...record, recordId, recordDigest: recordDigestFor({ ...record, recordId }) }
      })
      return sealBaseline({
        corpus: value.corpus,
        run: { ...value.run, runId },
        arms: value.arms,
        records,
        withheld: { arms: [], records: [] }
      })
    }
    const rerun = retargeted(baseline(), 'assembled-again')
    const stock = rerun.arms.find(({ armId }) => armId === 'stock')
    const stockRecords = rerun.records.filter(({ armId }) => armId === 'stock')
    const first = stockRecords[0]
    const withheldRerun = sealBaseline({
      corpus: rerun.corpus,
      run: rerun.run,
      arms: rerun.arms.filter(({ armId }) => armId !== 'stock'),
      records: rerun.records.filter(({ armId }) => armId !== 'stock'),
      withheld: {
        arms: [
          {
            armId: 'stock',
            role: 'control',
            configurationDigest: stock.configurationDigest,
            withheldBecause: 'field-not-portable'
          }
        ],
        records: stockRecords.map((record) => withoutContent(record, 'configuration-withheld'))
      }
    })
    expect(readBaselineExport(withheldRerun)).toMatchObject({ ok: true })
    const file = workEvidenceFile([baseline(), withheldRerun])
    const withheld = file.records.find(({ id }) => id === `benchmark:${first.recordId}`)
    expect(withheld.configurations).toEqual([])
    expect(withheld.task.arm).toContain('withheld')
    expect(withheld.attempts[0].configuration).toEqual({ unknown: 'withheld' })
    expect(withheld.attempts[0].spend).toEqual({ unknown: 'withheld' })
  })

  it('imports the stored real redacted baseline into Evaluations records, twice counting once', async () => {
    const stored = await storedBaseline()
    const file = workEvidenceFile([stored, stored])
    expect(readableFile.parse(file)).toEqual(file)
    const planned = stored.coverage.arms.reduce((sum, { planned: count }) => sum + count, 0)
    expect(planned).toBe(60)
    expect(file.records).toHaveLength(planned)
    expect(new Set(file.records.map(({ id }) => id)).size).toBe(planned)
    for (const record of file.records) {
      workEvidenceRecord.parse(record)
    }
    expect(file.records.some(({ task }) => task.arm.includes('synthetic'))).toBe(true)
    expect(file.records.some(({ task }) => task.arm.includes('live'))).toBe(true)
  })

  it('refuses a variant of the stored baseline that changes a result', async () => {
    const stored = await storedBaseline()
    const conflicting = JSON.parse(JSON.stringify(stored))
    const record = conflicting.records.find(
      ({ armId, status }) => armId === 'pi-bolt-scripted' && status === 'completed'
    )
    record.final = { ...record.final, verified: false, acceptancePassed: 0 }
    record.reason = 'acceptance-failed'
    record.recordDigest = recordDigestFor(record)
    const resealed = sealBaseline({
      corpus: conflicting.corpus,
      run: conflicting.run,
      arms: conflicting.arms,
      records: conflicting.records,
      withheld: conflicting.withheld
    })
    expect(readBaselineExport(resealed)).toMatchObject({ ok: true })
    expect(() => workEvidenceFile([stored, resealed])).toThrow('cannot be imported')
  })
  it('ingests the stored baseline through the Evaluations store, twice and conflicting', async () => {
    const outcomes = new DeliveryOutcomeFixture()
    try {
      const host = new WorkEvidenceHostFixture(outcomes.db, outcomes.project)
      const stored = await storedBaseline()
      const file = readableFile.parse(workEvidenceFile([stored, stored]))
      expect(file.records).toHaveLength(60)
      const saveAll = () =>
        file.records.map((record) =>
          host.store.save(record, canonicalDigest('work-record', record), host.now)
        )
      expect(saveAll()).toEqual(Array.from({ length: 60 }, () => 'saved'))
      expect(saveAll()).toEqual(Array.from({ length: 60 }, () => 'duplicate'))
      const conflicting = structuredClone(file.records[0])
      conflicting.elapsedMs = 999_999
      expect(
        host.store.save(conflicting, canonicalDigest('work-record', conflicting), host.now)
      ).toBe('conflict')
      const held = host.store.records().find(({ id }) => id === conflicting.id)
      expect(held?.elapsedMs).toEqual({ unknown: 'not_recorded' })
      const benchmarks = host.work().report.benchmarks
      expect(benchmarks).toHaveLength(4)
      expect(benchmarks.reduce((sum, { attempts }) => sum + attempts.total, 0)).toBe(60)
      const byArm = (part) => benchmarks.find(({ arm }) => arm?.startsWith(part))
      expect(byArm('pi-bolt-scripted')).toMatchObject({
        tasks: 15,
        states: { verified: 10, failed: 5, unknown: 0 }
      })
      expect(byArm('pi-bolt-scripted')?.arm).toContain('synthetic')
      expect(byArm('claude-code')).toMatchObject({ tasks: 15, states: { unknown: 15 } })
      expect(byArm('claude-code')?.arm).toContain('live')
      expect(byArm('codex')).toMatchObject({ tasks: 15, states: { unknown: 15 } })
      expect(byArm('pi-durable')).toMatchObject({ tasks: 15, states: { unknown: 15 } })
      expect(byArm('pi-durable')?.arm).toContain('synthetic')
    } finally {
      outcomes.close()
    }
  })
})
