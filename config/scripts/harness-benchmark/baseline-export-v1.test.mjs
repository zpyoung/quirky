import path from 'node:path'
import { describe, expect, it } from 'vitest'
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
import { NOTHING_IMPORTED, importBaseline, importedCoverage } from './baseline-import.ts'
import { heldOutAnswersIn } from './hidden-check-exposure.mjs'
import { readJson } from './json-file.mjs'
import { redactBaseline, withoutContent } from './redacted-baseline.mjs'
import { recordDigestFor } from './run-records-v1.ts'
import { buildReport } from './run-report.mjs'
import { loadCorpus } from './task-corpus.mjs'

const fixture = (name) =>
  readJson(path.join(import.meta.dirname, 'fixtures', 'pipeline-exercise', name))

const HIDDEN_CHECK = "test('keeps the seventh entry', () => {\n  assert.equal(limitOf(7), 4321)\n})"
const CORPUS = {
  tasks: TASKS.map((task) => ({
    ...task,
    canary: `canary-of-${task.taskId}`,
    prompt: 'Fix the limit.',
    starter: [],
    publicChecks: [],
    hiddenChecks: [{ name: 'acceptance.mjs', content: HIDDEN_CHECK }],
    standinEdits: { solve: [{ path: 'src/limit.ts', content: 'export const limit = 4321\n' }] }
  }))
}

const eachTask = (first, second) => (taskId) => (taskId === 'first' ? first : second)
const failed = verified({ reason: 'acceptance-failed', final: verdict({ acceptance: 0 }) })

/** One successful, one partly paid, one failed, one canceled and two missing attempts. */
const mixedRun = ({ stock = eachTask(verified(), timedOut), settings = {} } = {}) =>
  assembleRunRecords([
    assembleArm('stock', 'control', stock, { settings }),
    assembleArm('other', 'comparator', eachTask(failed, notRun('canceled', 'cost-ceiling'))),
    assembleArm('missing', 'comparator', () => notRun('unavailable', 'binary-missing'), {
      harnessVersion: null,
      model: null,
      effort: null
    })
  ])

const exported = (runRecords = mixedRun()) => redactBaseline(runRecords, CORPUS)
const resealed = ({ corpus, run, arms, records, withheld }, changes) =>
  sealBaseline({ corpus, run, arms, records, withheld, ...changes })
const withFirstWithheld = (baseline, changes = {}) => {
  const [first, ...records] = baseline.records
  const withheld = { ...withoutContent(first, 'value-not-portable'), ...changes }
  return resealed(baseline, { records, withheld: { arms: [], records: [withheld] } })
}
const problemsOf = (value) => readBaselineExport(value).problems ?? []
const denominators = ({ arms }) =>
  Object.fromEntries(arms.map(({ armId, planned, scored }) => [armId, [planned, scored]]))

describe('two exports', () => {
  it('are equal when only the declared observations differ', () => {
    const later = { observation: { startedAt: '2026-02-02T00:00:00.000Z', elapsedMs: 77 } }
    const again = exported(
      mixedRun({ stock: eachTask(verified(later), { ...timedOut, ...later }) })
    )
    expect(again).not.toEqual(exported())
    expect(again.baselineDigest).toBe(exported().baselineDigest)
    expect(problemsOf(again)).toEqual([])
  })

  it('differ when a result does', () => {
    const other = exported(mixedRun({ stock: () => verified() }))
    expect(other.baselineDigest).not.toBe(exported().baselineDigest)
  })
})

describe('reading a baseline', () => {
  it.each([
    ['a cost', ({ records }) => void (records[0].cost.micros = '1')],
    ['a task snapshot', ({ corpus }) => void (corpus.tasks[0].snapshotDigest = 'b'.repeat(64))],
    ['the input revision', ({ corpus }) => void (corpus.tasks[0].revision = 'b'.repeat(40))],
    ['a configuration', ({ arms }) => void (arms[0].configuration.effort = 'low')],
    ['a time', ({ records }) => void (records[0].observation.elapsedMs = 1)],
    ['the coverage', ({ coverage }) => void (coverage.arms[0].scored = 1)],
    ['the number of attempts', ({ records }) => void records.pop()],
    [
      'a result and its own digest',
      ({ records }) => {
        records[0].interventions.followUps = 9
        records[0].recordDigest = recordDigestFor(records[0])
      }
    ]
  ])('refuses one with %s changed after the export', (_what, change) => {
    const baseline = exported()
    expect(problemsOf(baseline)).toEqual([])
    change(baseline)
    expect(problemsOf(baseline)).not.toEqual([])
  })

  it('refuses a major version it does not know, of the baseline or of its records', () => {
    const baseline = exported()
    expect(problemsOf({ ...baseline, version: 2 })).toEqual(['version 2 is not supported'])
    expect(problemsOf({ ...baseline, source: { ...baseline.source, version: 2 } })).toEqual([
      expect.stringContaining('source.version')
    ])
  })
})

describe('importing', () => {
  const imported = (...baselines) =>
    baselines.reduce((held, baseline) => {
      const result = importBaseline(held, baseline)
      expect(result.problems).toBeUndefined()
      return result.imported
    }, NOTHING_IMPORTED)

  it('counts the same baseline once', () => {
    const once = imported(exported())
    expect(importBaseline(once, exported())).toMatchObject({ added: 0, duplicates: 6 })
    expect(importedCoverage(imported(exported(), exported()))).toEqual(exported().coverage)
  })

  it('adds nothing of a baseline that gives a known attempt another result', () => {
    const once = imported(exported())
    const conflicting = exported(mixedRun({ stock: () => verified() }))
    expect(importBaseline(once, conflicting)).toEqual({
      ok: false,
      problems: [expect.stringContaining('imported before with another result')]
    })
  })

  it.each([
    [
      'task',
      ({ corpus }) => ({
        corpus: {
          ...corpus,
          tasks: corpus.tasks.map((task) => ({ ...task, taskDigest: 'b'.repeat(64) }))
        }
      })
    ],
    ['setting', ({ run }) => ({ run: { ...run, seed: run.seed + 1 } })]
  ])('refuses a run it knows once a %s of that run has changed', (_what, change) => {
    const second = resealed(exported(), change(exported()))
    expect(problemsOf(second)).toEqual([])
    expect(importBaseline(imported(exported()), second)).toEqual({
      ok: false,
      problems: [expect.stringContaining('imported before with other tasks or settings')]
    })
  })
  it('refuses a run it knows once an arm configuration has changed', () => {
    const second = exported(mixedRun({ settings: { contextFiles: false } }))
    expect(problemsOf(second)).toEqual([])
    expect(importBaseline(imported(exported()), second)).toEqual({
      ok: false,
      problems: [expect.stringContaining('imported before with other tasks or settings')]
    })
  })

  it('takes a withheld attempt and its full copy for one, and keeps the full copy', () => {
    const partial = withFirstWithheld(exported())
    expect(problemsOf(partial)).toEqual([])
    for (const [first, second] of [
      [partial, exported()],
      [exported(), partial]
    ]) {
      const result = importBaseline(imported(first), second)
      expect(result).toMatchObject({ ok: true, added: 0, duplicates: 6 })
      expect(importedCoverage(result.imported)).toEqual(exported().coverage)
    }
  })

  it('refuses a withheld attempt that ended another way', () => {
    const other = withFirstWithheld(exported(), { status: 'timed-out' })
    expect(importBaseline(imported(exported()), other).problems).toEqual([
      expect.stringContaining('imported before with another result')
    ])
  })
})

describe('denominators', () => {
  it('are those of the benchmark report', () => {
    const source = mixedRun()
    const baseline = exported(source)
    expect(buildReport(baseline)).toEqual(buildReport(source))
    expect(denominators(baseline.coverage)).toEqual({
      missing: [2, 0],
      other: [2, 1],
      stock: [2, 2]
    })
  })

  it('still count an attempt that is withheld', () => {
    const source = mixedRun({
      stock: eachTask(verified({ modelsServed: ['canary-of-first'] }), timedOut),
      settings: { contextFiles: false }
    })
    const baseline = exported(source)
    const { coverage, records } = baseline
    expect(records).toHaveLength(5)
    expect(coverage).toMatchObject({ state: 'partial', arms: [{}, {}, { withheld: 1 }] })
    expect(denominators(coverage)).toEqual(denominators(buildReport(source)))
    const complete = buildReport(source).arms.filter(({ armId }) => armId !== 'stock')
    expect(buildReport(baseline).arms).toEqual(complete)
  })
})

describe('what leaves the machine', () => {
  it('keeps unknown and unsupported results as they were', () => {
    const source = mixedRun()
    const { arms, records } = exported(source)
    expect(records).toEqual(source.records)
    expect(arms).toEqual(source.arms)
  })

  it.each([
    ['a mark of a hidden check', 'canary-of-second', 'held-out-answer'],
    ['a secret', `sk-${'a1'.repeat(16)}`, 'value-not-portable'],
    ['an email address', 'local/someone@mail.example.com', 'value-not-portable'],
    ['a path in a home folder', 'local/Users/someone/model.gguf', 'value-not-portable'],
    ['a path in a temporary folder', 'local/var/folders/a1/model.gguf', 'value-not-portable']
  ])('withholds a record with %s and says why', (_what, name, withheldBecause) => {
    const baseline = exported(
      mixedRun({ stock: eachTask(verified({ modelsServed: [name] }), timedOut) })
    )
    expect(baseline.withheld.records).toEqual([
      expect.objectContaining({ armId: 'stock', status: 'completed', withheldBecause })
    ])
    expect(JSON.stringify(baseline)).not.toContain(name)
    expect(problemsOf(baseline)).toEqual([])
  })

  it('withholds an arm whose setting nobody has allowed, with its attempts', () => {
    const baseline = exported(mixedRun({ settings: { systemPrompt: 'be-brief' } }))
    expect(baseline.withheld).toMatchObject({
      arms: [{ armId: 'stock', withheldBecause: 'field-not-portable' }],
      records: [
        { withheldBecause: 'configuration-withheld' },
        { withheldBecause: 'configuration-withheld' }
      ]
    })
    expect(JSON.stringify(baseline)).not.toContain('be-brief')
    expect(problemsOf(baseline)).toEqual([])
  })

  it('is nothing when the run records hold text of their own', () => {
    const source = mixedRun()
    source.records[0].prompt = 'the raw prompt'
    expect(() => exported(source)).toThrow('cannot be used')
  })

  it('is nothing when the answers to look for are those of other tasks', () => {
    expect(() => redactBaseline(mixedRun(), loadCorpus())).toThrow('Its tasks changed since')
  })
})

describe('the stored pipeline exercise', () => {
  it('gives the stored baseline, which gives the stored report', async () => {
    const stored = await fixture('baseline.json')
    expect(redactBaseline(await fixture('run-records.json'), loadCorpus())).toEqual(stored)
    const reading = readBaselineExport(stored)
    expect(reading.problems).toBeUndefined()
    const report = await fixture('report.json')
    expect(buildReport(reading.baseline)).toEqual(report)
    expect(denominators(stored.coverage)).toEqual(denominators(report))
  })

  it('holds no answer to any task', async () => {
    const text = JSON.stringify(await fixture('baseline.json'))
    for (const task of loadCorpus().tasks) {
      expect(heldOutAnswersIn(task, text)).toEqual([])
      const [{ content }] = task.hiddenChecks
      expect(heldOutAnswersIn(task, `${text}${JSON.stringify(content)}`)).not.toEqual([])
    }
  })
})
