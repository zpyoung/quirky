import { expect, it } from 'vitest'
import type { PRCheckDetail } from '../../../shared/github/check-types'
import { ciOutcome } from './ci-check-evidence'

type Conclusion = PRCheckDetail['conclusion']

const done = (name: string, conclusion: Conclusion): PRCheckDetail => ({
  name,
  status: 'completed',
  conclusion,
  url: null
})
const running = (name: string): PRCheckDetail => ({
  name,
  status: 'in_progress',
  conclusion: null,
  url: null
})

it.each<[string, readonly PRCheckDetail[], string, string | null]>([
  [
    'every shard passed',
    [done('unit (1)', 'success'), done('unit (2)', 'success')],
    'passed',
    null
  ],
  ['one shard failed', [done('unit (1)', 'success'), done('unit (2)', 'failure')], 'failed', null],
  [
    'one shard was canceled',
    [done('unit (1)', 'success'), done('unit (2)', 'cancelled')],
    'canceled',
    null
  ],
  ['one shard still runs', [done('unit (1)', 'success'), running('unit (2)')], 'pending', null],
  ['the job was skipped', [done('unit (1)', 'skipped')], 'skipped', null],
  ['the job never ran', [done('lint', 'success')], 'unavailable', 'ci_check_missing'],
  ['the job may still be added', [running('lint')], 'pending', null]
])('reads CI when %s', (_case, checks, status, reason) => {
  expect(ciOutcome(['unit*'], checks)).toMatchObject({ status, reason })
})

it('needs every job a check names', () => {
  expect(ciOutcome(['unit', 'e2e'], [done('unit', 'success')])).toMatchObject({
    status: 'unavailable',
    reason: 'ci_check_missing'
  })
})
