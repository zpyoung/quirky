import {
  type CompletionClaim,
  isOpenVerificationItem,
  type VerificationChecklist,
  type VerificationItem
} from './verification-checklist'

const item = (
  id: string,
  title: string,
  kind: VerificationItem['kind'],
  status: VerificationItem['status'],
  reason: string | null,
  more: Partial<VerificationItem> = {}
): VerificationItem => ({ id, title, kind, status, reason, evidence: [], ...more })

/** A chat whose tests passed before the last edit. Every client that draws checks gets this one. */
export const STALE_PASS_CHECKLIST: VerificationChecklist = {
  version: 1,
  revision: 'list:0123456789abcdef',
  input: { kind: 'folder-manifest', id: 'c'.repeat(64) },
  checkedAt: 1_798_000_000_000,
  impact: 'known',
  requirements: { coverage: 'current', revision: 'scope-1' },
  items: [
    item('check:lint', 'Lint', 'diagnostics', 'passed', null, { runner: 'local' }),
    item(
      'requirement:REQ-2',
      'Shows a retry count',
      'requirement',
      'unverified',
      'no_check_mapped'
    ),
    item('check:unit', 'Unit tests', 'tests', 'stale', 'input_changed', {
      runner: 'ci',
      evidence: [{ id: 'ci:1', url: 'https://github.com/acme/app/actions/runs/1' }]
    }),
    item('check:speed', 'Benchmarks', 'performance', 'skipped', 'skipped_by_repository', {
      note: 'Measured in the nightly workflow.'
    })
  ],
  omitted: 0,
  openCount: 3
}

export const STALE_PASS_OPEN_IDS: readonly string[] = STALE_PASS_CHECKLIST.items
  .filter(isOpenVerificationItem)
  .map(({ id }) => id)

/** What the agent of that chat claimed by finishing: its tests passed, which they did earlier. */
export const STALE_PASS_CLAIM: CompletionClaim = {
  id: 'turn:1',
  reported: [{ item: 'check:unit', said: 'passed', evidence: 'report:1' }],
  observed: [{ evidence: 'run:9', outcome: 'succeeded' }],
  trace: { state: 'recorded', evidence: ['fp:7'] },
  warnings: [
    {
      item: 'requirement:REQ-2',
      kind: 'unsupported',
      reported: ['turn:1'],
      observed: [],
      verified: []
    },
    {
      item: 'check:unit',
      kind: 'stale',
      reported: ['turn:1', 'report:1'],
      observed: ['ci:1'],
      verified: []
    }
  ],
  later: [
    {
      item: 'check:lint',
      from: 'unverified',
      to: 'passed',
      reason: null,
      at: 1_798_000_000_001,
      evidence: ['ci:2']
    }
  ]
}
