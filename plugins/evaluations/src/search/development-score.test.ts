import { describe, expect, it } from 'vitest'
import type { AttemptRecording } from '../experiments/attempt-recording'
import { person, statement } from '../experiments/recorded-experiment.fixture'
import { developmentScore, type JudgedAttempt } from './development-score'
import { searchFile } from './manual-search.fixture'
import { baselineSubject, searchObjective } from './search-file'

const DIGEST = 'a'.repeat(64)
const file = searchFile()
const objective = searchObjective(file, {
  id: 'search',
  proposalId: 'search',
  projectKey: 'project:shop',
  dataset: { id: 'development', revision: 1, digest: DIGEST },
  deadlineAt: 2
})

function judged(
  family: string,
  outcome: 'passed' | 'failed' | 'unavailable' | null = 'passed',
  change: Partial<AttemptRecording> = {}
): JudgedAttempt {
  return {
    about: {
      taskId: family,
      inputDigest: DIGEST,
      family,
      label: 'defect',
      taskClass: 'review',
      risk: 'low',
      checks: ['right']
    },
    recording: {
      ...statement(),
      input: DIGEST,
      operationId: 'attempt',
      change: null,
      by: person,
      at: 1,
      ...change
    },
    tests: outcome && { outcome, failedChecks: outcome === 'failed' ? ['right'] : [] }
  }
}

function resultOf(attempts: readonly JudgedAttempt[]) {
  const about = {
    attemptId: 'attempt',
    candidateDigest: baselineSubject(file),
    evidenceId: 'tests',
    at: 1
  }
  return developmentScore(file, objective, about, attempts).result
}

const spend = (micros: number) => ({ currency: 'USD' as const, micros })

describe('what one attempt says about a setup', () => {
  it.each([
    ['passed its tests', judged('alpha'), 1, 'passed'],
    ['failed its tests', judged('alpha', 'failed'), 0, 'failed'],
    ['ran out of time', judged('alpha', 'passed', { ended: 'timed-out' }), 0, 'passed'],
    ['took too long', judged('alpha', 'passed', { durationMs: 600_001 }), 0, 'passed'],
    ['took all of its time', judged('alpha', 'passed', { durationMs: 600_000 }), 0, 'passed'],
    ['cost too much', judged('alpha', 'passed', { spend: spend(500_001) }), 0, 'passed'],
    ['cost all it may', judged('alpha', 'passed', { spend: spend(500_000) }), 1, 'passed'],
    ['cost nobody knows what', judged('alpha', 'passed', { spend: null }), null, 'passed'],
    ['took nobody knows how long', judged('alpha', 'passed', { durationMs: null }), null, 'passed'],
    ['ran elsewhere', judged('alpha', 'failed', { environment: 'macOS 15' }), null, 'unknown'],
    ['used another provider', judged('alpha', 'passed', { providers: null }), null, 'unknown'],
    [
      'went on in an old session',
      judged('alpha', 'passed', { isNewSession: false }),
      null,
      'unknown'
    ],
    ['has no test result', judged('alpha', 'unavailable'), null, 'unknown'],
    ['was never made', { ...judged('alpha', null), recording: null }, null, 'unknown']
  ])('%s', (_name, attempt, quality, constraint) => {
    const { measurements, constraints } = resultOf([attempt])
    expect(measurements['hidden-tests-passed']).toMatchObject({
      value: quality,
      samples: quality === null ? 0 : 1
    })
    expect(constraints).toMatchObject([{ id: 'check:right', status: constraint }])
  })
})

it('counts cases of one family once, so that many alike prove no more than one', () => {
  const alike = Array.from({ length: 8 }, () => judged('alpha'))
  const { measurements } = resultOf([...alike, judged('beta', 'failed')])
  expect(measurements['hidden-tests-passed']).toMatchObject({ value: 0.5, samples: 2 })
})

it('gives no range for the cost when one attempt has none', () => {
  const others = ['beta', 'gamma'].map((family) => judged(family))
  const costOf = (first: JudgedAttempt) => resultOf([first, ...others]).measurements.cost
  expect(costOf(judged('alpha')).uncertainty).toMatchObject({
    low: expect.any(Number),
    high: expect.any(Number)
  })
  expect(costOf(judged('alpha', 'passed', { spend: null }))).toMatchObject({
    value: 250_000,
    uncertainty: { low: null, high: null },
    samples: 2
  })
})
