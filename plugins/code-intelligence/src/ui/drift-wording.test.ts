import { expect, it } from 'vitest'
import { limitsText, retryText, unknownTexts, unseenTexts } from './drift-wording.js'

const t = (text: string, values: Record<string, unknown> = {}) =>
  text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
const run = (about: string | null, result = 'none_seen') => ({
  approvalId: `run-${about}`,
  run: 'ci-1',
  about,
  result
})
const scenario = (...runs: ReturnType<typeof run>[]) => ({
  rule: { expects: { steps: null } },
  runs,
  runsOmitted: 0,
  counterexamples: [],
  insufficient: [],
  insufficientOmitted: 0
})
const ANSWER = { observed: 'runs', limits: [], omitted: { runs: 0 } }

it('counts no run of the version before for the version on the screen', () => {
  const before = scenario(run('before'), run('another_version'))
  expect(unseenTexts(before, t)).toEqual([
    'Runs of the version before that show no disagreement: 1. That says nothing about this version.'
  ])
  expect(unknownTexts(before, t)).toEqual(['No recorded run is of this version.'])
  expect(limitsText(before, ANSWER, true, t)).toBe('')

  const both = scenario(run('this_index'), run('before'))
  expect(unseenTexts(both, t)).toHaveLength(2)
  expect(unknownTexts(both, t)).toEqual([])
  expect(limitsText(both, ANSWER, true, t)).toBe('Runs that gave an answer: 1 of 1.')
  // Nobody can say which version a run is of whose build isn't indexed.
  expect(unknownTexts(scenario(run(null, 'unknown')), t)).toEqual([])
})

it('says of a retry that it is of the version before', () => {
  const retry = {
    run: 'ci-1',
    operation: '0'.repeat(32),
    failed: ['a'],
    failedOmitted: 0,
    insideCompleted: false
  }
  expect(retryText({ ...retry, about: 'before' }, t)).toContain(
    'Run ci-1 is of the version before.'
  )
  expect(retryText({ ...retry, about: 'this_index' }, t)).not.toContain('version before')
})
