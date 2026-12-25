import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { summarizeRecoveryObservations } from './summarize-recovery-observations.mjs'

const reference = readFileSync('docs/reference/recovery-guarantees.md', 'utf8')
const observation = {
  request: 'plugin job',
  owner: 'plugin project store',
  exit: 'after intent',
  lost: 'host',
  outcome: 'held as unknown, nothing started',
  counters: { launchRequests: 1, sessionsStarted: 0 }
}

it('reports a zero as zero and a counter the fixture never read as not counted', () => {
  const summary = summarizeRecoveryObservations(`${JSON.stringify(observation)}\n`, reference)
  expect(summary).toContain(
    '| plugin job | plugin project store | after intent | host | not counted | 1 | 0 | not counted | not counted | not counted | not counted | not counted | held as unknown, nothing started |'
  )
})

it('lists every unknown in the reference, and nothing after that section', () => {
  const summary = summarizeRecoveryObservations(JSON.stringify(observation), reference)
  const [, unknowns] = summary.split('\n## Unknowns\n')
  expect(unknowns.match(/^- /gm)?.length).toBeGreaterThan(0)
  expect(unknowns).not.toMatch(/^## /m)
})

it('fails rather than publishing an empty matrix or dropping the unknowns', () => {
  expect(() => summarizeRecoveryObservations('', reference)).toThrow('no observations')
  expect(() => summarizeRecoveryObservations(JSON.stringify(observation), '# Recovery\n')).toThrow(
    'no Unknowns section'
  )
})
