import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PiBoltCompatibilityReportSchema } from '../../../src/shared/pi-bolt-harness-compatibility.ts'
import { readExpectedResults, resultDifferences } from './expected-results.mjs'

const RESULTS_DIR = path.join(import.meta.dirname, 'results')
const LINUX_1_6_0 = { piBoltVersion: '1.6.0', platform: 'linux-x64' }
const committed = () => readExpectedResults(RESULTS_DIR, LINUX_1_6_0)

const withCheck = (results, id, outcome) => ({
  ...results,
  checks: results.checks.map((check) =>
    check.id === id ? { id, title: check.title, model: check.model, ...outcome } : check
  )
})

describe('committed results', () => {
  it('can each be read by the host', () => {
    const reports = readdirSync(RESULTS_DIR).filter((name) => name.includes('-'))

    expect(reports.length).toBeGreaterThan(0)
    for (const name of reports) {
      const report = JSON.parse(readFileSync(path.join(RESULTS_DIR, name), 'utf8'))
      expect(PiBoltCompatibilityReportSchema.safeParse(report).error).toBeUndefined()
    }
  })

  it('still agree with the first 1.6.0 baseline', () => {
    const expected = committed()

    expect(expected.baseline.checks.some(({ status }) => status === 'does-not-work')).toBe(true)
    expect(resultDifferences(expected, expected.recorded)).toEqual([])
  })
})

describe('differences', () => {
  it('reports a known failure that starts to work, against both records', () => {
    const expected = committed()
    const fixed = withCheck(expected.recorded, 'close-and-reopen', { status: 'works' })

    expect(resultDifferences(expected, fixed)).toEqual([
      expect.stringMatching(/^close-and-reopen: committed does-not-work .* says works$/),
      expect.stringMatching(/^close-and-reopen: the baseline has does-not-work .* says works$/)
    ])
  })

  it('reports a check that stops working, by its status and its reason', () => {
    const { recorded } = committed()
    const changed = (outcome) =>
      resultDifferences(
        { recorded, baseline: null },
        withCheck(recorded, 'one-continuation', outcome)
      )

    expect(changed({ status: 'unsupported', reason: 'gone' })).toEqual([
      'one-continuation: committed works, this run says unsupported (gone)'
    ])
    expect(changed({ status: 'works' })).toEqual([])
  })

  it('reports a missing check, another extension build and an unknown platform', () => {
    const { recorded } = committed()
    const shorter = { ...recorded, checks: recorded.checks.slice(1), extensionBuild: 'other' }

    expect(resultDifferences({ recorded, baseline: null }, shorter)).toEqual([
      expect.stringContaining('extensionBuild'),
      'versions: committed works, this run says no result'
    ])
    const elsewhere = { ...recorded, platform: 'plan9-mips' }
    expect(resultDifferences(readExpectedResults(RESULTS_DIR, elsewhere), elsewhere)).toEqual([
      'no results are committed for 1.6.0-plan9-mips.json'
    ])
  })
})
