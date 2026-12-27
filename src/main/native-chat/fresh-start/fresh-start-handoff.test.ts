import { expect, it } from 'vitest'
import type { ChatContextEntry } from '../../../shared/chat-context/chat-context'
import type { VerificationItem } from '../../../shared/verification-checklist'
import { ALL_SPENT } from '../check-plan/check-plan-records'
import type { CheckEvidenceNow } from '../check-plan/host-check-plan'
import type { FileNow } from './approved-files'
import { freshStartHandoff, freshStartKept, freshStartPreviewId } from './fresh-start-handoff'
import type { FreshStartApproval } from './fresh-start-records'

const entry = (id: string, more: Partial<ChatContextEntry> = {}): ChatContextEntry => ({
  id,
  section: 'working',
  scope: 'chat',
  author: 'user',
  text: `text of ${id}`,
  revision: '1',
  required: false,
  estimatedTokens: 10,
  included: true,
  reason: 'fits',
  sent: null,
  ...more
})
const check = (id: string, status: VerificationItem['status']): VerificationItem => ({
  id: `check:${id}`,
  title: `Check ${id}`,
  kind: 'tests',
  status,
  reason: null,
  evidence: []
})

const APPROVED = 'a'.repeat(64)
const LEFT = 'b'.repeat(64)
const APPROVAL: FreshStartApproval = {
  words: [
    { id: 'm1', kind: 'message', text: 'Set up the retries.' },
    { id: 'm2', kind: 'request', text: 'Fix the timeout in `src/retry.ts`.' },
    { id: 'm3', kind: 'steering', text: 'Keep the public names.' }
  ],
  olderMessages: 0,
  files: [{ path: 'src/retry.ts', digest: APPROVED }],
  missing: [],
  changed: [{ path: 'src/queue.ts', digest: LEFT }],
  facts: ['Attempt 1 took 3 turns.'],
  claimed: ['Unit tests'],
  passed: ['check:unit'],
  failures: { 'check:types': { recordId: 'run-1', text: 'Types failed: TS2322' } },
  input: 'input-1',
  spent: ALL_SPENT,
  attempts: ['parent']
}
const EVIDENCE: CheckEvidenceNow = {
  items: [check('unit', 'passed'), check('types', 'failed')],
  passedAt: {},
  failures: { 'check:types': { recordId: 'run-1', text: 'The output is gone' } },
  input: 'input-1',
  claimed: []
}
const CONTEXT = { goal: null, entries: [entry('pin')] }
const FILES: [string, FileNow][] = [
  ['src/retry.ts', { digest: APPROVED }],
  ['src/queue.ts', { digest: LEFT }]
]

const handoff = ({
  approval = APPROVAL,
  evidence = EVIDENCE,
  files = FILES
}: {
  approval?: FreshStartApproval
  evidence?: CheckEvidenceNow
  files?: [string, FileNow][]
} = {}) =>
  freshStartHandoff({
    start: { successorId: 'chat-2', parentId: 'parent', approval },
    context: CONTEXT,
    evidence,
    filesNow: new Map(files),
    directory: '/work',
    permissionMode: undefined
  })

function sent(...input: Parameters<typeof handoff>) {
  const made = handoff(...input)
  if (made.status === 'paused') {
    throw new Error(`${made.reason}: ${made.subject}`)
  }
  return made
}

it('gives the person’s words, results on these files, and what was only claimed as claimed', () => {
  const { text, manifest } = sent()
  for (const part of [
    'Set up the retries.',
    'Fix the timeout in `src/retry.ts`.',
    'Keep the public names.',
    'text of pin',
    'Check unit: passed',
    // What the host stored of the failure, since its output may be gone with the old chat.
    'Types failed: TS2322',
    'It said “Unit tests” passed. Quirky has no pass of it.'
  ]) {
    expect(text).toContain(part)
  }
  expect(manifest.audit).toEqual({ previousAttempts: ['chat:parent'], withheld: [] })
})

it('names the specialists of an earlier attempt for the record alone', () => {
  const { text, manifest } = sent({ approval: { ...APPROVAL, specialists: ['task-1'] } })
  expect(manifest.audit.previousAttempts).toEqual(['chat:task-1', 'chat:parent'])
  expect(text).not.toContain('task-1')
})

it('withholds a pass that is older than the files, and names what changed', () => {
  const { text, manifest } = sent({
    evidence: {
      ...EVIDENCE,
      items: [check('unit', 'unverified'), check('types', 'unverified')],
      failures: {},
      input: 'input-2'
    },
    files: [
      ['src/retry.ts', { digest: APPROVED }],
      ['src/queue.ts', { problem: 'missing' }]
    ]
  })
  expect(text).not.toContain('Check unit: passed')
  expect(text).not.toContain('TS2322')
  expect(text).toContain('Files in this workspace changed after the user started this chat')
  expect(manifest.audit.withheld.map(({ id }) => id).toSorted()).toEqual([
    'changed-0',
    'outdated-pass-0'
  ])
})

it.each<[string, FileNow]>([
  ['changed', { digest: 'c'.repeat(64) }],
  ['is gone', { problem: 'missing' }]
])('waits for the person when a file they named %s', (_what, now) => {
  expect(handoff({ files: [['src/retry.ts', now]] })).toMatchObject({
    status: 'paused',
    subject: 'named-0'
  })
})

it('stays within the format’s limit however much there is, and never drops the person’s part', () => {
  const words = Array.from({ length: 60 }, (_, index) => ({
    id: `s-${index}`,
    kind: 'steering' as const,
    text: `Steer ${index}`
  }))
  const many = Array.from({ length: 200 }, (_, index) => `src/f-${index}.ts`)
  const { text } = sent({
    approval: {
      ...APPROVAL,
      words: [...APPROVAL.words, ...words],
      changed: many.map((path) => ({ path, digest: LEFT }))
    },
    files: [...FILES, ...many.map((path): [string, FileNow] => [path, { digest: LEFT }])]
  })
  expect(text).toContain('Steer 0')
  expect(text).toContain('Steer 59')
})

it('shows the person the same standing before they agree', () => {
  const kept = freshStartKept(APPROVAL, CONTEXT, EVIDENCE, '/work')
  expect(kept.map(({ kind, standing }) => `${kind} ${standing}`)).toEqual([
    'request approved',
    'steering approved',
    'pin approved',
    'message approved',
    'workspace approved',
    'file approved',
    'check verified',
    'check failed',
    'file unverified',
    'attempt unverified',
    'claim unverified'
  ])
})

it('names another preview when a pin, a word or a named file changes, not when a check does', () => {
  const id = (approval: Partial<FreshStartApproval>, context = CONTEXT) =>
    freshStartPreviewId('m2', { ...APPROVAL, ...approval }, context, undefined)
  const shown = id({})
  expect(id({ passed: [], failures: {}, changed: [] })).toBe(shown)
  expect(id({ files: [] })).not.toBe(shown)
  expect(id({ words: APPROVAL.words.slice(0, 2) })).not.toBe(shown)
  expect(id({}, { goal: null, entries: [entry('pin', { revision: '2' })] })).not.toBe(shown)
  // What an agent only suggested isn't carried, so it is no change.
  expect(
    id({}, { goal: null, entries: [entry('pin'), entry('idea', { reason: 'suggested' })] })
  ).toBe(shown)
})
