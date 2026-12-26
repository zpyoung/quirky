import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { digestOf } from '../harness-benchmark/run-records-v1.ts'
import { seededRandom } from './kill-sweep.mjs'
import {
  FAULT_SAFETY_VIOLATIONS,
  FAULT_SWEEP_ROUNDS,
  TRACE_EXPORT_SUPPORT,
  REQUIRED_FAULT_CATEGORIES,
  checkFaultReport,
  faultReportSummary,
  faultTrialDigest,
  faultTrialJobs,
  faultTrialManifest
} from './fault-manifest.mjs'

const frozen = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fault-trials.json'), 'utf8'))

describe('the frozen fault trials', () => {
  it('match the cases the runner would play now', () => {
    expect(frozen).toEqual({ ...faultTrialManifest(), digest: faultTrialDigest() })
  })

  it('carry the digest of their own content', () => {
    const { digest, ...manifest } = frozen
    expect(digestOf(manifest)).toBe(digest)
  })

  it('cover every failure kind of the native-harness comparison', () => {
    const categories = new Set(frozen.cases.map(({ category }) => category))
    for (const category of REQUIRED_FAULT_CATEGORIES) {
      expect(categories.has(category)).toBe(true)
    }
  })

  it('name every trial once, sweep rounds and seeds included', () => {
    const names = frozen.cases.map(({ name }) => name)
    expect(new Set(names).size).toBe(names.length)
    expect(frozen.sweepRounds).toBe(FAULT_SWEEP_ROUNDS)
    expect(names.filter((name) => name.startsWith('kill-anywhere-'))).toHaveLength(
      FAULT_SWEEP_ROUNDS
    )
    expect(seededRandom(7)()).toBe(seededRandom(7)())
  })
})
describe('checking a fault report', () => {
  const zeroViolations = Object.fromEntries(FAULT_SAFETY_VIOLATIONS.map((key) => [key, 0]))

  function validReport() {
    const manifest = faultTrialManifest()
    const descriptorByName = new Map(manifest.cases.map((faultCase) => [faultCase.name, faultCase]))
    const results = faultTrialJobs(manifest).map((job) => {
      const violations =
        job.profile === 'unguarded-control'
          ? { ...zeroViolations, duplicateMutations: 1 }
          : {
              ...zeroViolations,
              ...(job.profile === 'library'
                ? (descriptorByName.get(job.name)?.libraryViolations ?? {})
                : {})
            }
      return {
        name: job.name,
        ...(job.round === undefined ? {} : { round: job.round }),
        profile: job.profile,
        category: job.category,
        interrupts: descriptorByName.get(job.name).interrupts,
        exitPoint: descriptorByName.get(job.name).exitPoint,
        passed: true,
        violations,
        observed: { edits: 0, sends: [] }
      }
    })
    const totals = {}
    for (const profile of ['library', 'guarded', 'unguarded-control']) {
      const own = results.filter((result) => result.profile === profile)
      totals[profile] = {
        runs: own.length,
        ...Object.fromEntries(
          FAULT_SAFETY_VIOLATIONS.map((key) => [
            key,
            own.reduce((sum, r) => sum + r.violations[key], 0)
          ])
        )
      }
    }
    const outcomes = {}
    for (const profile of ['library', 'guarded', 'unguarded-control']) {
      const own = results.filter((result) => result.profile === profile)
      outcomes[profile] = { runs: own.length, passed: own.length, failed: 0 }
    }
    return {
      faultDigest: faultTrialDigest(manifest),
      faultVersion: manifest.version,
      sweepRounds: manifest.sweepRounds,
      frozenSweepRounds: manifest.sweepRounds,
      revision: 'a'.repeat(40),
      partial: false,
      passed: true,
      traceReplay: { ...TRACE_EXPORT_SUPPORT, trials: results.length },
      coverage: { expected: results.length, recorded: results.length, complete: true },
      totals,
      outcomes,
      results
    }
  }

  const cloned = (report) => JSON.parse(JSON.stringify(report))
  const problemsOf = (report) => checkFaultReport(report, undefined, 'a'.repeat(40))

  it('digests exactly as the benchmark contracts do, without their loader', () => {
    expect(faultTrialDigest()).toBe(digestOf(faultTrialManifest()))
  })

  it('accepts a complete report bound to the frozen manifest', () => {
    expect(problemsOf(validReport())).toEqual([])
    expect(faultReportSummary(validReport(), undefined, 'a'.repeat(40))).toContain('Gate: passed')
  })

  it('refuses a guarded regression instead of approving it', () => {
    const report = cloned(validReport())
    const guarded = report.results.find(({ profile }) => profile === 'guarded')
    guarded.violations.duplicateMutations = 1
    expect(problemsOf(report)).toEqual(
      expect.arrayContaining([expect.stringContaining('guarded has duplicateMutations 1')])
    )
    expect(faultReportSummary(report, undefined, 'a'.repeat(40))).toContain('REFUSED')
  })

  it('refuses unknown digests, revisions, trials and violation kinds', () => {
    const wrongDigest = cloned(validReport())
    wrongDigest.faultDigest = '0'.repeat(64)
    expect(problemsOf(wrongDigest)).toEqual(
      expect.arrayContaining([expect.stringContaining('does not match the frozen manifest')])
    )

    const noRevision = cloned(validReport())
    delete noRevision.revision
    expect(problemsOf(noRevision)).toEqual(
      expect.arrayContaining([expect.stringContaining('does not name its source revision')])
    )

    const missingTrial = cloned(validReport())
    missingTrial.results.pop()
    expect(problemsOf(missingTrial)).toEqual(
      expect.arrayContaining([expect.stringContaining('is missing')])
    )

    const unknownTrial = cloned(validReport())
    unknownTrial.results.push({ ...unknownTrial.results[0], name: 'not-a-frozen-trial' })
    expect(problemsOf(unknownTrial)).toEqual(
      expect.arrayContaining([expect.stringContaining('not in the frozen manifest')])
    )

    const unknownViolation = cloned(validReport())
    unknownViolation.results.find(({ profile }) => profile === 'guarded').violations.mysteryKind = 2
    expect(problemsOf(unknownViolation)).toEqual(
      expect.arrayContaining([expect.stringContaining('unknown violation mysteryKind')])
    )
  })

  it('refuses malformed reports as a list, never a throw', () => {
    for (const bad of [null, [], 'report', 42, { results: 'no' }, { results: [null, 42, []] }]) {
      const problems = problemsOf(bad)
      expect(Array.isArray(problems)).toBe(true)
      expect(problems.length).toBeGreaterThan(0)
    }
    expect(() => faultReportSummary(null, undefined, 'a'.repeat(40))).not.toThrow()
    expect(faultReportSummary(null, undefined, 'a'.repeat(40))).toContain('REFUSED')
  })

  it('refuses empty, null and array observed outcomes', () => {
    for (const observed of [null, [], {}, { sends: 'no' }]) {
      const report = cloned(validReport())
      report.results.find(({ profile }) => profile === 'guarded').observed = observed
      expect(problemsOf(report)).toEqual(
        expect.arrayContaining([expect.stringContaining('no replayable observed outcome')])
      )
    }
  })

  it('refuses failed controls, unclaimed passes and partial reports with full keys', () => {
    const failedControl = cloned(validReport())
    failedControl.results.find(({ profile }) => profile === 'unguarded-control').passed = false
    expect(problemsOf(failedControl)).toEqual(
      expect.arrayContaining([expect.stringContaining('did not pass')])
    )

    const unclaimed = cloned(validReport())
    unclaimed.passed = false
    expect(problemsOf(unclaimed)).toEqual(
      expect.arrayContaining([expect.stringContaining('does not claim a pass')])
    )

    for (const partial of [true, undefined]) {
      const report = cloned(validReport())
      if (partial === undefined) {
        delete report.partial
      } else {
        report.partial = partial
      }
      expect(problemsOf(report)).toEqual(
        expect.arrayContaining([
          expect.stringContaining('partial or does not declare itself complete')
        ])
      )
    }
  })

  it('refuses category and interrupts mismatches against the manifest', () => {
    const wrongCategory = cloned(validReport())
    wrongCategory.results.find(({ profile }) => profile === 'guarded').category = 'bogus'
    expect(problemsOf(wrongCategory)).toEqual(
      expect.arrayContaining([expect.stringContaining('category does not match')])
    )

    const wrongInterrupts = cloned(validReport())
    wrongInterrupts.results.find(({ profile }) => profile === 'guarded').interrupts = 'bogus'
    expect(problemsOf(wrongInterrupts)).toEqual(
      expect.arrayContaining([expect.stringContaining('interrupts do not match')])
    )
  })

  it('refuses doctored totals, outcomes and coverage instead of trusting them', () => {
    const wrongTotals = cloned(validReport())
    wrongTotals.totals.guarded.runs = 999
    expect(problemsOf(wrongTotals)).toEqual(
      expect.arrayContaining([expect.stringContaining('totals do not match the recomputed')])
    )

    const wrongOutcomes = cloned(validReport())
    wrongOutcomes.outcomes.guarded.failed = 7
    expect(problemsOf(wrongOutcomes)).toEqual(
      expect.arrayContaining([expect.stringContaining('outcomes do not match the recomputed')])
    )

    const wrongCoverage = cloned(validReport())
    wrongCoverage.coverage.complete = false
    expect(problemsOf(wrongCoverage)).toEqual(
      expect.arrayContaining([expect.stringContaining('coverage does not match the recomputed')])
    )
  })

  it('binds the revision to the independently expected checkout', () => {
    const report = validReport()
    expect(checkFaultReport(report, undefined, 'b'.repeat(40))).toEqual(
      expect.arrayContaining([
        expect.stringContaining('does not match the expected checkout revision')
      ])
    )
    expect(checkFaultReport(report)).toEqual(
      expect.arrayContaining([expect.stringContaining('no independently expected source revision')])
    )
    expect(checkFaultReport(report, undefined, 'a'.repeat(40))).toEqual([])
  })

  it('counts the trace replay gap instead of claiming a replay', () => {
    expect(faultReportSummary(validReport(), undefined, 'a'.repeat(40))).toContain(
      'Trace replay (FAB-142): unsupported'
    )
    const claimed = cloned(validReport())
    claimed.traceReplay = {
      exporter: 'somewhere',
      seam: 'something',
      status: 'supported',
      replayed: 3,
      trials: claimed.results.length
    }
    expect(problemsOf(claimed)).toEqual(
      expect.arrayContaining([expect.stringContaining('unsupported trace replay gap')])
    )
  })

  it('refuses a report whose controls never went wrong', () => {
    const report = cloned(validReport())
    for (const result of report.results) {
      if (result.profile === 'unguarded-control') {
        result.violations = { ...zeroViolations }
      }
    }
    expect(problemsOf(report)).toEqual(
      expect.arrayContaining([expect.stringContaining('guarded zero proves nothing')])
    )
  })
})
