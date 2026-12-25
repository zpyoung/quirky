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

it('reports a reviewed issue start in its own table, with the build it was measured on', () => {
  const row = {
    request: 'reviewed issue pipeline',
    owner: 'local folder',
    scenario: 'one stage, owner answer',
    startRoute: 'quirky.pipelines runs.start@2',
    build: {
      headSha: null,
      checkedOutSha: 'c0ffee',
      plugins: { 'quirky.issues': { version: '1.0.0', workerSha256: 'abc' } },
      routes: { 'quirky.pipelines runs.start@2': 'available' }
    },
    counts: { runsCreated: 1, launchRequests: 1, sessionsStarted: 1, checksRun: 0 }
  }
  const refused = { ...row, scenario: 'no version 2 start', startRoute: null, build: undefined }
  const report = [observation, row, { ...refused, owner: 'local worktree' }]
  const summary = summarizeRecoveryObservations(
    report.map((entry) => JSON.stringify(entry)).join('\n'),
    reference
  )
  expect(summary).not.toContain('| reviewed issue pipeline |')
  expect(summary.match(/\| Checked out \| c0ffee \|/g)).toHaveLength(1)
  expect(summary).toContain('| quirky.pipelines runs.start@2 | available |')
  expect(summary).toContain(
    '| no version 2 start | local worktree | none | 1 | 1 | 1 | not counted | not counted | not counted | not counted | not counted | not counted | 0 | not counted |'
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
