// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context, PullRequestObservation } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  fixtureRun,
  fixtureStage,
  RunHistoryFixture,
  type FixtureEvidence
} from '../../plugins/evaluations/src/contracts/run-history-fixture'
import evaluations from '../../plugins/evaluations/src/worker'

const PROJECT = 'project:shop'
const DAY = 86_400_000
const [REVIEWED, FIXED, REPAIRED] = ['c', 'd', 'e'].map((digit) => digit.repeat(40))
const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: unknown): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', async () => ({
  ...(await import('../../src/packages/plugin-sdk/panel-translations.js')),
  invoke: (command: string, input: unknown) => host.invoke(command, input),
  onPanelShown: () => {},
  onPanelSlot: () => {},
  registerView: () => {}
}))

let profile: string
let provider: RunHistoryFixture
let worker: Awaited<ReturnType<typeof preparePlugin>>

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-08-01T12:00:00.000Z') })
  profile = mkdtempSync(join(tmpdir(), 'evaluations-verification-'))
  provider = new RunHistoryFixture()
  provider.runsVersion = 2
  const { contributes } = JSON.parse(readFileSync('plugins/evaluations/quirky-plugin.json', 'utf8'))
  worker = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }: { id: string }) => id),
    ['pullRequest.observed']
  )
})
afterEach(() => {
  evaluations.dispose?.()
  document.body.innerHTML = ''
  vi.resetModules()
  vi.useRealTimers()
  rmSync(profile, { recursive: true, force: true })
})

const contextFor = (kind: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands and events use only the host capabilities given here.
  ({
    invocation: { kind, subject: 'owner', projectKeys: [PROJECT] },
    profile: { directory: async () => ({ path: profile, generation: 'current' }) },
    projects: {
      catalog: async () => ({
        approved: [PROJECT],
        projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: ['repo-app'] }],
        folders: [],
        worktrees: [{ id: 'app', repoId: 'repo-app', projectId: 'shop' }]
      })
    },
    requests: { send: provider.send }
  }) as unknown as Context

const text = (label: string) =>
  document.querySelector(`section[aria-label="${label}"]`)?.textContent ?? ''
async function click(name: string, within = 'main') {
  const target = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)].find(
      ({ textContent }) => textContent === name
    )
    if (!found) {
      throw new Error(`No ${name} button in: ${document.body.textContent?.slice(0, 4000)}`)
    }
    return found
  })
  target.click()
}
function type(label: string, value: string) {
  const id = [...document.querySelectorAll<HTMLLabelElement>('#results label')].find(
    ({ textContent }) => textContent === label
  )?.htmlFor
  const field = document.getElementById(id ?? '')
  if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) {
    throw new Error(`No ${label} field`)
  }
  field.value = value
  expect(field.value).toBe(value)
}

async function open(kind = 'desktop') {
  vi.resetModules()
  host.invoke = (command, input) => worker(command, contextFor(kind), input)
  document.body.innerHTML = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
  await import('../../plugins/evaluations/src/ui/evaluations.js')
  await vi.waitFor(() => expect(text('Execution')).toContain('Completed'))
  await click('Outcomes')
}
const REPORT = 'What checks and reviews caught'
async function openReport() {
  await click('See what checks and reviews caught')
  await vi.waitFor(() => expect(text(REPORT)).toContain('Confirmed defects'))
}
/** Opens one finding, decides it with a reason and comes back to the report. */
async function decide(finding: string, ruling: string) {
  await click(finding, 'section[aria-label="Findings"]')
  await vi.waitFor(() => expect(text('Decide')).not.toBe(''))
  const option = [...document.querySelectorAll('option')].find(
    ({ textContent }) => textContent === ruling
  )
  type('Why? Kept in the history', `Reproduced ${finding}.`)
  type('Decision', option?.value ?? ruling)
  await click('Save the decision')
  await vi.waitFor(() => expect(text('History')).toContain(`Reproduced ${finding}.`))
}
async function back() {
  await click('Back to checks and reviews')
  await vi.waitFor(() => expect(text(REPORT)).toContain('Confirmed defects'))
}
/** The cells of one detector's row, by the heading of their column. */
function detectorRow(name: string): Record<string, string> {
  const table = [...document.querySelectorAll('section[aria-label="By comparable work"] table')].at(
    0
  )
  const headings = [...(table?.querySelectorAll('th') ?? [])].map(({ textContent }) => textContent)
  const cells = [...(table?.querySelectorAll('tbody tr') ?? [])]
    .map((row) => [...row.querySelectorAll('td')].map(({ textContent }) => textContent ?? ''))
    .find(([first]) => first?.includes(name))
  return Object.fromEntries(headings.map((heading, index) => [heading, cells?.[index] ?? '']))
}

const usd = (dollars: number) => ({
  currency: 'USD',
  micros: `${dollars}000000`,
  quality: 'reported' as const
})
type Session = ReturnType<typeof fixtureStage>['sessions'][number]
const session = (
  id: string,
  role: string,
  dollars: number | null,
  more: Partial<Session> = {}
) => ({
  sessionId: id,
  chargeId: `chg_${id}`,
  memberKey: 'worktree:app',
  role,
  attempt: 1,
  round: 0,
  agent: 'claude',
  model: 'opus',
  startedAt: '2026-08-01T10:15:00.000Z',
  endedAt: '2026-08-01T10:22:00.000Z',
  outcome: 'completed',
  cost:
    dollars === null
      ? { currency: null, micros: null, quality: 'unavailable' as const }
      : usd(dollars),
  ...more
})
function commit(
  runId: string,
  issue: string,
  dollars: number,
  sessions: Session[],
  evidence: FixtureEvidence
) {
  provider.commit(
    PROJECT,
    fixtureRun(runId, {
      status: 'completed',
      finishedAt: '2026-08-01T11:10:00.000Z',
      cost: usd(dollars)
    }),
    [
      fixtureStage({ checks: [], sessions: sessions.filter(({ role }) => role === 'work') }),
      fixtureStage({
        stageId: 'review',
        name: 'Review',
        checks: [],
        sessions: sessions.filter(({ role }) => role !== 'work')
      })
    ]
  )
  provider.evidence.set(runId, {
    tracker: { namespace: 'linear', id: issue, uid: null },
    ...evidence
  })
}
function emit(number: number, state: PullRequestObservation['pr']['state'], body = '') {
  const payload: PullRequestObservation = {
    projectKey: PROJECT,
    worktreeId: 'app',
    body,
    pr: {
      number,
      title: 'Save orders',
      url: `https://github.com/shop/app/pull/${number}`,
      headRefName: `change-${number}`,
      state,
      checksStatus: 'success'
    }
  }
  return worker.emit('pullRequest.observed', contextFor('event'), payload)
}

it('counts a shared defect, one only the second reviewer saw and one CI caught, and blames only who should have seen it', async () => {
  commit(
    'run-1',
    'SHOP-1',
    11,
    [
      session('build', 'work', 4),
      session('first', 'check', 1),
      session('second', 'check', 2, { agent: 'codex', model: null }),
      session('fix', 'fix', 2),
      session('again', 'check', 1, { round: 1 })
    ],
    {
      reviews: [
        {
          outcome: 'failed',
          commit: REVIEWED,
          at: '2026-08-01T10:20:00.000Z',
          attempt: 1,
          round: 0,
          sessionId: 'first',
          findings: ['orders-lost'],
          criteria: ['orders-saved'],
          criterion: 'orders-saved'
        },
        {
          outcome: 'failed',
          commit: REVIEWED,
          at: '2026-08-01T10:21:00.000Z',
          attempt: 1,
          round: 0,
          sessionId: 'second',
          findings: ['order-list-empty', 'stale-total'],
          criteria: ['orders-saved'],
          criterion: 'orders-saved'
        },
        {
          outcome: 'passed',
          commit: FIXED,
          at: '2026-08-01T10:41:00.000Z',
          attempt: 1,
          round: 1,
          sessionId: 'again',
          criteria: ['orders-saved'],
          repairs: ['att_fix']
        }
      ],
      checks: [
        { outcome: 'failed', commit: FIXED, at: '2026-08-01T10:50:00.000Z' },
        { outcome: 'passed', commit: REPAIRED, at: '2026-08-01T11:05:00.000Z' }
      ],
      launches: [
        {
          attemptKey: 'att_fix',
          sessionId: 'fix',
          chargeId: 'chg_fix',
          at: '2026-08-01T10:25:00.000Z'
        }
      ]
    }
  )
  await open()
  await click('Start following outcomes')
  await openReport()
  expect(text(REPORT)).toContain('Cost per caught defectUndefined: no defect caught')
  expect(text('Findings').match(/Hidden until decided/g)).toHaveLength(4)

  await decide('orders-lost', 'A defect of its own')
  await back()
  await decide('order-list-empty', 'The same defect as orders-lost')
  await back()
  await decide('stale-total', 'A defect of its own')
  expect(text('This defect')).toContain('Missed it')
  await back()
  await decide('ci:tests-pass', 'A defect of its own')

  // The first reviewer passed the very commit CI failed on; what both saw before is for a person.
  const looks = () =>
    [...document.querySelectorAll('section[aria-label="This defect"] tbody tr')].map(
      (row) => row.querySelectorAll('td')[4]?.textContent
    )
  expect(looks()).toEqual([
    'Unknown: was the defect there?',
    'Unknown: was the defect there?',
    'Unknown: was it meant to catch this?'
  ])
  const press = async (row: number, name: string, expected: string) => {
    type('Why? Kept in the history', 'Ran the failing test on that commit.')
    const found = document.querySelectorAll('section[aria-label="This defect"] tbody tr')[row]
    ;[...(found?.querySelectorAll('button') ?? [])]
      .find(({ textContent }) => textContent === name)
      ?.click()
    await vi.waitFor(() => expect(looks()[row]).toBe(expected))
  }
  await press(0, 'Defect was there', 'Unknown: was it meant to catch this?')
  expect(looks()[1]).toBe('Unknown: was it meant to catch this?')
  await press(1, 'Not meant to', 'No: it wasn’t meant to catch this')
  await press(0, 'Meant to catch it', 'Missed it')
  expect(looks()).toEqual(['Missed it', 'No: it wasn’t meant to catch this', 'Missed it'])
  await back()

  expect(text(REPORT)).toContain('Confirmed defects3Caught by a check or reviewer: 3')
  expect(text(REPORT)).toContain('Detections4Defects found by several: 1 · By one only: 2')
  expect(text(REPORT)).toContain('Missed by an earlier check2 of 3')
  expect(text(REPORT)).toContain('Cost per caught defect$1.33')
  expect(text(REPORT)).toContain('Reviews and verification$4.00 (Reported)')
  expect(text(REPORT)).toContain('Repairs after a finding$2.00 (Reported)')
  expect(text(REPORT)).toContain('Other work$4.00 (Reported)')
  expect(text(REPORT)).toContain('Run costs that no session accounts for$1.00 (Reported)')
  expect(text(REPORT)).toContain('Delivery cost$11.00 (Reported)')
  expect(detectorRow('(claude opus)')).toMatchObject({
    Caught: '1',
    'Only this one': '0',
    'Others too': '1',
    First: '1',
    Missed: '2'
  })
  expect(detectorRow('(codex)')).toMatchObject({
    Caught: '2',
    'Only this one': '1',
    'Others too': '1',
    First: '1',
    Missed: '0'
  })
  expect(detectorRow('ci:tests-pass')).toMatchObject({
    Caught: '1',
    'Only this one': '1',
    First: '1',
    Missed: '0',
    Cost: 'Not shared by Pipelines'
  })
  // Another review passed the first two after the fix, and CI passed on a newer commit.
  expect(text(REPORT)).toContain('20m 0sPassed again independently: 3 of 3')
  // The fix and the review of it, without the second review of the same commit.
  expect(text(REPORT)).toContain('Cost of repairs and checking them again$3.00 (Reported)')
})

it('leaves the cost of a catch undefined without a confirmed defect, and agrees with the outcomes report', async () => {
  commit(
    'run-1',
    'SHOP-1',
    5,
    [
      session('build', 'work', 2),
      session('answered', 'check', 1),
      session('silent', 'check', null, { agent: 'codex', outcome: 'timeout' })
    ],
    {
      pullRequest: { provider: 'github', repo: 'shop/app', number: 1 },
      reviews: [
        {
          outcome: 'failed',
          commit: REVIEWED,
          at: '2026-08-01T10:20:00.000Z',
          attempt: 1,
          round: 0,
          sessionId: 'answered',
          findings: ['unused-import', 'race']
        }
      ]
    }
  )
  await open()
  await click('Start following outcomes')
  await vi.waitFor(() => expect(text('Issues')).toContain('SHOP-1'))
  await emit(1, 'merged')
  await emit(1, 'merged')
  const charge = (amount: string) =>
    worker('outcomes.act', contextFor('desktop'), {
      projectKey: PROJECT,
      action: 'charge',
      operationId: 'verify-1',
      issueKey: 'linear:SHOP-1',
      kind: 'verification',
      currency: 'USD',
      amount,
      occurredAt: Date.now(),
      evidence: null,
      note: 'Checked again.'
    })
  vi.setSystemTime(Date.now() + 9 * DAY)
  await emit(2, 'merged', 'Reverts #1')
  await emit(2, 'merged', 'Reverts #1')
  vi.setSystemTime(Date.now() - 9 * DAY)
  await charge('2')
  await charge('3')
  await charge('3')
  vi.setSystemTime(Date.now() + 10 * DAY)
  // The provider only learns now what the silent reviewer cost.
  provider.chargeLate(PROJECT, 'run-1', usd(6))

  await open()
  await vi.waitFor(() => expect(text('Delivery outcomes')).toContain('$'))
  await click('Refresh')
  await vi.waitFor(() => expect(text('Delivery outcomes')).toContain('Delivery cost$9.00'))
  await openReport()
  await decide('unused-import', 'False alarm')
  await back()
  expect(text(REPORT)).toContain('Confirmed defects0')
  expect(text(REPORT)).toContain('Cost per caught defectUndefined: no defect caught')
  expect(text(REPORT)).toContain(
    'Findings3 (Not decided: 2 · Defect: 0 · False alarm: 1 · Disputed: 0 · Flaky check: 0)'
  )
  expect(text('Findings').match(/Reverted/g)).toHaveLength(1)
  expect(text(REPORT)).toContain('Delivery cost$9.00')
  // $1 for the answer, $3 for the last amount of the late charge; the silent one is still unknown.
  expect(text(REPORT)).toContain('Reviews and verification$4.00 (Partial)')
  expect(text(REPORT)).toContain('Run costs that no session accounts for$3.00 (Reported)')
  expect(detectorRow('(codex opus)')).toMatchObject({
    'Times run': '1 · Timed out: 1',
    Missed: '0',
    Cost: 'Unavailable'
  })
  expect(detectorRow('(claude opus)')).toMatchObject({
    'Decided findings that were defects': expect.stringContaining('0 of 1'),
    'Cost per caught defect': 'Undefined: no defect caught'
  })

  await open('paired-device')
  await openReport()
  await click('unused-import')
  await vi.waitFor(() => expect(text('Decide')).toContain('Change this in the desktop app'))
  expect(text('Finding')).toContain('Shown only in the desktop app')
  await expect(
    worker('outcomes.act', contextFor('paired-device'), {
      projectKey: PROJECT,
      action: 'judge-objection',
      operationId: 'phone',
      recordKey: 'fnd_run-1_0_0',
      ruling: { verdict: 'new-defect' },
      note: 'From a phone.',
      evidence: null
    })
  ).rejects.toThrow('scope_denied')
})

it('hides where files are on the host from a paired device, in an objection and in its run', async () => {
  const at = '2026-08-01T10:50:00.000Z'
  const printed = 'FAIL /Users/zoe/shop/src/pay.test.ts > refunds twice'
  provider.commit(
    PROJECT,
    fixtureRun('run-1', { status: 'completed', finishedAt: '2026-08-01T11:10:00.000Z' }),
    [
      fixtureStage({
        stageId: 'ci',
        name: 'CI',
        checks: [
          {
            memberKey: 'worktree:app',
            outcome: 'failed',
            attempt: 1,
            round: 0,
            at,
            diagnostic: printed
          }
        ]
      })
    ]
  )
  provider.evidence.set('run-1', {
    tracker: { namespace: 'linear', id: 'SHOP-1', uid: null },
    checks: [{ outcome: 'failed', commit: FIXED, at }]
  })
  await open()
  await click('Start following outcomes')
  await openReport()

  const reads = [
    ['outcomes.read', { view: 'objection', recordKey: 'chk_run-1_0' }],
    ['panel.read', { view: 'run', runId: 'run-1' }]
  ] as const
  for (const [command, input] of reads) {
    const shownTo = async (kind: string) =>
      JSON.stringify(
        await worker(command, contextFor(kind), { projectKey: PROJECT, ...input })
      ).match(/FAIL \S+ > refunds twice/)?.[0]
    expect(await shownTo('desktop')).toBe(printed)
    expect(await shownTo('paired-device')).toBe('FAIL [redacted-path] > refunds twice')
  }
})
