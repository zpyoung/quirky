import { expect, it } from 'vitest'
import type { VerificationItem } from '../../../shared/verification-checklist'
import { claimWarnings } from './claim-warnings'

const RUN = 'run:1'
const item = (
  status: VerificationItem['status'],
  reason: string | null,
  kind: VerificationItem['kind'] = 'tests'
): VerificationItem => ({
  id: 'check:unit',
  title: 'Unit tests',
  kind,
  status,
  reason,
  evidence: [{ id: RUN }]
})

it.each([
  ['stale', 'input_changed', 'stale'],
  ['pending', 'being_corrected', 'pending'],
  ['canceled', null, 'missing'],
  ['unverified', 'not_run', 'missing'],
  ['unverified', 'runs_in_ci', 'missing'],
  ['unavailable', 'lock_busy', 'missing'],
  ['unavailable', 'folder_unreadable', 'unsupported'],
  ['unverified', 'partial_run', 'unsupported'],
  ['skipped', 'skipped_by_repository', 'unsupported']
] as const)(
  'says an item that is %s for %s is %s, on observed evidence',
  (status, reason, kind) => {
    expect(claimWarnings({ id: 'turn:1', reported: [] }, [item(status, reason)])).toEqual([
      { item: 'check:unit', kind, reported: ['turn:1'], observed: [RUN], verified: [] }
    ])
  }
)

it.each([
  ['passed', 'contradicted'],
  ['not-run', 'contradicted'],
  // It said so itself, and its work still isn't shown to hold.
  ['failed', 'unsupported']
] as const)('calls a failure that the agent reported as %s %s', (said, kind) => {
  const reported = [{ item: 'check:unit', said, evidence: 'report:1' }]
  expect(claimWarnings({ id: 'turn:1', reported }, [item('failed', null)])).toEqual([
    { item: 'check:unit', kind, reported: ['turn:1', 'report:1'], observed: [], verified: [RUN] }
  ])
})

it('calls a pass that a failure on other files replaced stale, on the failure’s evidence', () => {
  const statement = { id: 'turn:1', reported: [], passedBefore: ['check:unit'] }
  expect(claimWarnings(statement, [item('failed', null)])).toEqual([
    { item: 'check:unit', kind: 'stale', reported: ['turn:1'], observed: [], verified: [RUN] }
  ])
})

it('is cleared by a pass alone, whatever the agent reported', () => {
  const reported = [{ item: 'check:unit', said: 'failed' as const, evidence: 'report:1' }]
  expect(claimWarnings({ id: 'turn:1', reported }, [item('passed', null)])).toEqual([])
})

it('names a requirement only when no check speaks for it', () => {
  const kinds = (reason: string) =>
    claimWarnings({ id: 'turn:1', reported: [] }, [item('unverified', reason, 'requirement')]).map(
      ({ kind }) => kind
    )
  expect(kinds('no_check_mapped')).toEqual(['unsupported'])
  expect(kinds('not_run')).toEqual([])
})
