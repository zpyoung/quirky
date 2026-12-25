import { expect, it } from 'vitest'
import type { VerificationChecklist, VerificationStatus } from '../../verification-checklist'
import { adaptReport } from '../present-report'
import { isSettled, saysEnded, type DelegatedTask, type RequestStanding } from './request-progress'

const REPORT = { template: 'progress.v1', title: 'Fixing the retry' }
const STANDING: RequestStanding = { agent: 'finished', delegated: [], ended: null }

function checklist(statuses: VerificationStatus[], omitted = 0): VerificationChecklist {
  return {
    version: 1,
    revision: 'list-1',
    input: { kind: 'git-worktree', id: '9f8e7d6c5b4a3210' },
    checkedAt: 0,
    impact: 'known',
    requirements: { coverage: 'none', revision: null },
    items: statuses.map((status, at) => ({
      id: `check:${at}`,
      title: `Check ${at}`,
      kind: 'tests',
      status,
      reason: null,
      evidence: []
    })),
    omitted,
    openCount: statuses.filter((status) => status !== 'passed').length + omitted
  }
}

/** What the card says in its view and in the text above it. */
function drawn(
  checks: VerificationChecklist | null,
  standing: Partial<RequestStanding> = {}
): [string, string] {
  const adapted = adaptReport(REPORT, checks, { ...STANDING, ...standing })
  if (!adapted.ok) {
    throw new Error(JSON.stringify(adapted.errors))
  }
  return [JSON.stringify(adapted.spec), adapted.summary]
}
const task = (state: DelegatedTask['state'], at = 0): DelegatedTask => ({
  id: `task-${at}`,
  label: `Helper ${at}`,
  state
})

it('counts each kind of open work in words, and never takes it for a pass', () => {
  const statuses = ['passed', 'failed', 'pending', 'stale', 'canceled', 'unavailable'] as const
  const delegated = (['working', 'failed', 'stopped', 'unverifiable'] as const).map(task)
  for (const said of drawn(checklist([...statuses], 2), { delegated })) {
    expect(said).toContain(
      'Checks: 1 of 8 passed, 1 failed, 1 running, 1 out of date, 1 canceled, 1 unavailable'
    )
    expect(said).toContain(
      'Delegated work: 0 of 4 finished, 1 failed, 1 running, 1 canceled, 1 unavailable'
    )
    expect(said).toMatch(/2 more checks not listed/)
  }
})

it.each([
  ['good', checklist(['passed']), STANDING],
  ['warn', null, STANDING],
  ['warn', checklist(['passed']), { ...STANDING, agent: 'lost' as const }],
  ['info', checklist(['passed', 'pending']), STANDING],
  ['info', checklist(['passed']), { ...STANDING, delegated: [task('idle')] }],
  ['bad', checklist(['failed', 'pending']), STANDING]
])('is %s only for what is known', (tone, checks, standing) => {
  expect(drawn(checks, standing)[0]).toContain(`"tone":"${tone}"`)
  expect(isSettled(checks, standing)).toBe(tone === 'good' || tone === 'warn')
})

it('says in its last words that it ended, and never by what else it says', () => {
  const delegated = [{ ...task('completed'), label: 'ended when you sent another message' }]
  const running = { agent: 'working', delegated } as const
  expect(saysEnded(drawn(null, running)[1])).toBe(false)
  for (const ended of ['new-message', 'turned-off'] as const) {
    const [, text] = drawn(null, { ...running, ended })
    expect(saysEnded(text)).toBe(true)
    expect(text).toContain('The agent was still working when updates ended')
  }
})

it('shows a name that holds a link or markup as something plain', () => {
  const delegated = [{ ...task('working'), label: 'see https://example.com <b>now</b>' }]
  const checks = checklist(['passed'])
  const [item] = checks.items
  const linked = item ? [{ ...item, title: '[Checks](https://example.com)' }] : []
  for (const said of drawn({ ...checks, items: linked }, { delegated })) {
    expect(said).toContain('Task 1')
    expect(said).not.toContain('example.com')
  }
})

it('stays a card however much there is', () => {
  const checks = checklist(Array.from({ length: 40 }, () => 'failed' as const))
  const delegated = Array.from({ length: 200 }, (_, at) => ({
    ...task('working', at),
    label: 'x'.repeat(400)
  }))
  const [view, text] = drawn(checks, { delegated })
  expect(view).toContain('170 more tasks not listed here')
  expect(text).toContain('190 more tasks not listed in this message')
})
