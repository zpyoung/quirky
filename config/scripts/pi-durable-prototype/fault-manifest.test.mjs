import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { digestOf } from '../harness-benchmark/run-records-v1.ts'
import { seededRandom } from './kill-sweep.mjs'
import {
  FAULT_SAFETY_VIOLATIONS,
  FAULT_SWEEP_ROUNDS,
  FAULT_TRACE_REPLAY,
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
    const descriptorByName = new Map(
      manifest.cases.map(({ name }) => [name, manifest.cases.find((c) => c.name === name)])
    )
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
        passed: true,
        violations,
        observed: {}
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
    return {
      faultDigest: faultTrialDigest(manifest),
      faultVersion: manifest.version,
      sweepRounds: manifest.sweepRounds,
      revision: 'a'.repeat(40),
      traceReplay: FAULT_TRACE_REPLAY,
      totals,
      results
    }
  }

  const cloned = (report) => JSON.parse(JSON.stringify(report))
  const problemsOf = (report) => checkFaultReport(report)

  it('digests exactly as the benchmark contracts do, without their loader', () => {
    expect(faultTrialDigest()).toBe(digestOf(faultTrialManifest()))
  })

  it('accepts a complete report bound to the frozen manifest', () => {
    expect(problemsOf(validReport())).toEqual([])
    expect(faultReportSummary(validReport())).toContain('Gate: passed')
  })

  it('refuses a guarded regression instead of approving it', () => {
    const report = cloned(validReport())
    const guarded = report.results.find(({ profile }) => profile === 'guarded')
    guarded.violations.duplicateMutations = 1
    expect(problemsOf(report)).toEqual(
      expect.arrayContaining([expect.stringContaining('guarded has duplicateMutations 1')])
    )
    expect(faultReportSummary(report)).toContain('REFUSED')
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
