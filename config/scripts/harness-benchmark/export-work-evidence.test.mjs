import { describe, expect, it } from 'vitest'
import { workEvidenceFile as readableFile } from '../../../plugins/evaluations/src/work-evidence/work-record'
import { workEvidenceRecord } from '../../../src/shared/plugins/work-evidence'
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
import { withoutContent } from './redacted-baseline.mjs'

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
})
