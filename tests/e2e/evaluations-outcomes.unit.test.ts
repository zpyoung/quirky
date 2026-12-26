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
import { OUTCOME_RULE } from '../../plugins/evaluations/src/contracts/delivery-outcome-fixture'
import evaluations from '../../plugins/evaluations/src/worker'
import type { ValidDiscoveredPlugin } from '../../src/main/plugins/plugin-discovery'
import { sendPluginRequest } from '../../src/main/plugins/plugin-requests'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'

const PROJECT = 'project:shop'
const DAY = 86_400_000
const COMMIT = 'c'.repeat(40)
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

function discovered(id: string): ValidDiscoveredPlugin {
  const source = readFileSync(`plugins/${id}/quirky-plugin.json`, 'utf8')
  return {
    manifest: pluginManifestSchema.parse(
      JSON.parse(source.replaceAll('__FIRST_V2_HOST__', '2.0.0'))
    ),
    pluginKey: `quirky.${id}`,
    projectScopes: [PROJECT],
    rootDir: '',
    isDev: false,
    contentHash: null,
    consentFingerprint: id,
    generation: 'current'
  }
}
const plugins = new Map(
  ['pipelines', 'issues', 'evaluations'].map(discovered).map((plugin) => [plugin.pluginKey, plugin])
)

let profile: string
let provider: RunHistoryFixture
let asked: string[]
let issueStatus: Record<string, string>
let worker: Awaited<ReturnType<typeof preparePlugin>>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-08-01T12:00:00.000Z') })
  profile = mkdtempSync(join(tmpdir(), 'evaluations-outcomes-'))
  provider = new RunHistoryFixture()
  provider.runsVersion = 2
  asked = []
  issueStatus = { 'uid-1': 'done', 'uid-2': 'todo' }
})
afterEach(() => {
  evaluations.dispose?.()
  document.body.innerHTML = ''
  vi.resetModules()
  vi.useRealTimers()
  rmSync(profile, { recursive: true, force: true })
})

/** The host's own routing and the shipped manifests decide what Evaluations may ask. */
const send: Context['requests']['send'] = (request) => {
  const caller = plugins.get('quirky.evaluations')
  if (!caller) {
    throw new Error('Expected Evaluations')
  }
  return sendPluginRequest(
    caller,
    request,
    (key) => plugins.get(key),
    () => true,
    async ({ pluginKey }) => ({
      commands: [],
      lastActivityAt: () => 0,
      deliverEvent: () => {},
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: () => {},
      onExit: () => {},
      invokeCommand: async () => {
        asked.push(`${pluginKey} ${request.name}@${request.version}`)
        if (pluginKey === 'quirky.pipelines') {
          const answer = await provider.send(request)
          return answer.available ? answer.result : null
        }
        const uid = JSON.stringify(request.input).includes('uid-1') ? 'uid-1' : 'uid-2'
        const known = { uid, id: uid, revision: 1, projectKey: PROJECT, title: 'An issue' }
        return { ok: true, value: { ...known, status: issueStatus[uid] } }
      }
    })
  )
}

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
    jobs: { checkpoint: async () => ({}) },
    requests: { send },
    repositoryReviews: {
      inspect: async ({ known }: { known: { number: number } }) => {
        asked.push(`review ${known.number}`)
        return { state: known.number === 1 ? 'merged' : 'closed', identity: known, headSha: COMMIT }
      }
    }
  }) as unknown as Context

async function startWorker() {
  worker = await preparePlugin(
    evaluations,
    discovered('evaluations').manifest.contributes.commands.map(({ id }) => id),
    ['pullRequest.observed']
  )
}
const tick = () =>
  worker('job.tick', contextFor('job'), {
    lease: { jobId: 'observe', token: 'lease' }
  })

async function open(kind = 'desktop') {
  vi.resetModules()
  host.invoke = (command, input) => worker(command, contextFor(kind), input)
  document.body.innerHTML = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
  await import('../../plugins/evaluations/src/ui/evaluations.js')
  await vi.waitFor(() => expect(text('Execution')).toContain('Completed'))
}

const text = (label: string) =>
  document.querySelector(`section[aria-label="${label}"]`)?.textContent ?? ''
async function click(name: string) {
  const target = await vi.waitFor(() => {
    const found = [...document.querySelectorAll('button')].find(
      ({ textContent }) => textContent === name
    )
    if (!found) {
      throw new Error(`No ${name} button in: ${document.body.textContent?.slice(0, 3000)}`)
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
}

const passed = [{ outcome: 'passed' as const, commit: COMMIT, at: '2026-08-01T10:25:00.000Z' }]
function commit(
  runId: string,
  dollars: number,
  issue: string | null,
  run: Partial<Parameters<typeof fixtureRun>[1]> = {},
  evidence: FixtureEvidence = {}
) {
  provider.commit(
    PROJECT,
    fixtureRun(runId, {
      status: 'completed',
      finishedAt: '2026-08-01T10:30:00.000Z',
      cost: { currency: 'USD', micros: `${dollars}000000`, quality: 'reported' },
      ...run
    }),
    [fixtureStage()]
  )
  provider.evidence.set(runId, {
    ...(issue
      ? { tracker: { namespace: 'quirky.issues', id: `SHOP-${issue}`, uid: `uid-${issue}` } }
      : {}),
    reviews: passed,
    ...evidence
  })
}
function emit(
  number: number,
  state: PullRequestObservation['pr']['state'],
  checksStatus: PullRequestObservation['pr']['checksStatus'] = 'success'
) {
  const payload: PullRequestObservation = {
    projectKey: PROJECT,
    worktreeId: 'app',
    body: '',
    pr: {
      number,
      title: 'Save orders',
      url: `https://github.com/shop/app/pull/${number}`,
      headRefName: `change-${number}`,
      state,
      checksStatus
    }
  }
  return worker.emit('pullRequest.observed', contextFor('event'), payload)
}

it('shows $11 per success after a restart, a late check and a person’s look, with $4 of experiments apart', async () => {
  const pullRequest = (number: number) => ({
    pullRequest: { provider: 'github' as const, repo: 'shop/app', number }
  })
  commit('run-abandoned', 3, '1', { status: 'stopped' })
  commit('run-kept', 5, '1', { startedAt: '2026-08-01T10:10:00.000Z' }, pullRequest(1))
  commit('run-failed', 2, '2', {}, pullRequest(2))
  commit('run-replay', 4, null, { purpose: 'replay', parentRunId: 'run-kept' })
  await startWorker()
  await open()
  await click('Outcomes')
  await click('Start following outcomes')
  await vi.waitFor(() => expect(text('Success rule')).toContain('Outcomes are being followed.'))
  await tick()
  for (const [number, state] of [
    [1, 'merged'],
    [1, 'merged'],
    [2, 'closed']
  ] as const) {
    await emit(number, state)
  }
  vi.setSystemTime(Date.now() + DAY)
  await tick()
  expect(asked.filter((name) => name.startsWith('review')).sort()).toEqual(['review 1', 'review 2'])

  evaluations.dispose?.()
  await startWorker()
  vi.setSystemTime(Date.now() + 7 * DAY)
  await tick()
  await tick()
  expect(asked.filter((name) => name === 'review 1')).toHaveLength(2)
  expect(asked.filter((name) => name === 'quirky.issues lookup@1')).toHaveLength(4)

  await open()
  await vi.waitFor(() => expect(text('Delivery outcomes')).toContain('No confirmed success yet'))
  await click('Open the issues')
  await vi.waitFor(() => expect(text('Issues')).toContain('nobody has checked since the window'))
  expect(text('Where these facts come from')).toContain('Deployment and production health.')
  await click('SHOP-1')
  await vi.waitFor(() => expect(text('Pull requests')).toContain('Day 7: made'))
  type('What did you see?', 'Read the issue and the history of the branch.')
  await click('Record this')
  await vi.waitFor(() => expect(text('Outcome')).toContain('Confirmed: stayed fixed'))
  type('When it happened', '2026-08-01T10:20')
  type('What did you see?', 'From the referee log.')
  type('Operation ID', 'referee-1')
  type('Amount', '1')
  await click('Add the charge')
  await vi.waitFor(() => expect(text('Outcome')).toContain('Delivery cost$9.00 (Reported)'))

  evaluations.dispose?.()
  await startWorker()
  await open('paired-device')
  const overview = text('Delivery outcomes')
  expect(overview).toContain('Confirmed successes1 of 2Failed: 1 · Pending: 0 · Unknown: 0')
  expect(overview).toContain('Cost per successful issue$11.00Delivery cost$11.00')
  expect(overview).toContain('not in the delivery cost$4.00 (Reported) · 1')
  await click('Outcomes')
  await click('SHOP-1')
  await vi.waitFor(() => expect(text('History')).toContain('From the referee log.'))
  expect(document.querySelectorAll('#view-root input')).toHaveLength(0)
  await expect(
    worker('outcomes.act', contextFor('paired-device'), {
      projectKey: PROJECT,
      action: 'track',
      on: false
    })
  ).rejects.toThrow('scope_denied')
})

it('sees a merge that only the later check could show, such as on a host without the desktop app', async () => {
  commit(
    'run-headless',
    3,
    '1',
    {},
    { pullRequest: { provider: 'github', repo: 'shop/app', number: 1 } }
  )
  await startWorker()
  await worker('outcomes.act', contextFor('desktop'), {
    projectKey: PROJECT,
    action: 'rule',
    rule: OUTCOME_RULE,
    after: 0
  })
  await tick()
  vi.setSystemTime(Date.now() + DAY)
  await tick()
  await open()
  await click('Outcomes')
  await click('SHOP-1')
  await vi.waitFor(() => expect(text('Outcome')).toContain('Pending: the window is still open'))
})

it('lets a person link work by hand, take a mistake back and keep both in the history', async () => {
  commit('run-by-hand', 3, null, {}, { reviews: [] })
  await startWorker()
  await open()
  await click('Outcomes')
  await click('Start following outcomes')
  await vi.waitFor(() => expect(text('Links to settle')).toContain('run-by-hand'))
  commit('run-later', 1, null, {}, { reviews: [] })
  await click('Refresh')
  await vi.waitFor(() => expect(text('Links to settle')).toContain('run-later'))
  type('Issue ID for a run', 'NOTES-7')
  type('Why? Kept in the history', 'Started from a note.')
  await click('Link to the issue')
  await vi.waitFor(() => expect(text('Outcome')).toContain('Unknown: no delivery seen'))
  type('What did you see?', 'Merged on GitHub.')
  type('Pull request address', 'https://github.com/shop/app/pull/7')
  type('Status', 'merged')
  await click('Link the pull request')
  await vi.waitFor(() => expect(text('Outcome')).toContain('Pending: the window is still open'))

  type('What did you see?', 'A regression.')
  type('Event', 'regression')
  await click('Record this')
  await vi.waitFor(() => expect(text('Outcome')).toContain('Failed: caused a regression'))
  type('What did you see?', 'It came from another change.')
  const mistake = [...document.querySelectorAll('section[aria-label="History"] tbody tr')].find(
    ({ textContent }) => textContent?.includes('A regression.')
  )
  mistake?.querySelector('button')?.click()
  await vi.waitFor(() => expect(text('Outcome')).toContain('Pending: the window is still open'))
  expect(text('History')).toContain('Taken back by owner: It came from another change.')

  type('What did you see?', 'This pull request is for another issue.')
  await click('Not this issue')
  await vi.waitFor(() => expect(text('Outcome')).toContain('Unknown: no delivery seen'))
  expect(text('History')).toContain('github:shop/app#7 → manual:NOTES-7: linked')
  expect(text('History')).toContain('github:shop/app#7 → manual:NOTES-7: not linked')
})

it('asks for and stores nothing more until someone turns it on', async () => {
  commit('run-1', 3, '1')
  await startWorker()
  await tick()
  await emit(1, 'merged')
  vi.setSystemTime(Date.now() + 8 * DAY)
  await tick()
  expect(asked.filter((name) => !/runs\.(list|get|changes)/.test(name))).toEqual([])
  await open()
  expect(text('Delivery outcomes')).toContain('Not followed yet.')
  await click('Outcomes')
  await click('Start following outcomes')
  await vi.waitFor(() => expect(text('Success rule')).toContain('Outcomes are being followed.'))
  expect(text('Issues')).toContain('SHOP-1Unknown: no delivery seen')
})

it('gives older runs their turn when the evidence of the newest never fits in the time', async () => {
  commit('run-older', 3, '1')
  commit('run-endless', 5, '2', { startedAt: '2026-08-01T10:10:00.000Z' })
  const answer = provider.send
  vi.spyOn(provider, 'send').mockImplementation((request) => {
    if (JSON.stringify(request.input).includes('run-endless')) {
      if (request.name === 'runs.snapshot') {
        vi.setSystemTime(Date.now() + 19_900)
      }
      if (request.name === 'runs.evidence') {
        return new Promise(() => {})
      }
    }
    return answer(request)
  })
  await startWorker()
  await worker('outcomes.act', contextFor('desktop'), {
    projectKey: PROJECT,
    action: 'rule',
    rule: OUTCOME_RULE,
    after: 0
  })
  for (let minute = 0; minute < 4; minute += 1) {
    await tick()
    vi.setSystemTime(Date.now() + 60_000)
  }
  await open()
  await click('Outcomes')
  await vi.waitFor(() => expect(text('Issues')).toContain('SHOP-1'))
})

it('gives a run with a parent to the same issue in the outcomes and in the verified work', async () => {
  commit('run-first', 3, '1')
  commit('run-retry', 1, null, { parentRunId: 'run-first' })
  commit('run-of-another-issue', 5, '2', { parentRunId: 'run-first' })
  await startWorker()
  const send = (command: string, input: object) =>
    worker(command, contextFor('desktop'), { projectKey: PROJECT, ...input })
  await send('outcomes.act', { action: 'rule', rule: OUTCOME_RULE, after: 0 })
  await tick()
  expect(await send('outcomes.read', { view: 'report' })).toMatchObject({
    issues: expect.arrayContaining([
      expect.objectContaining({ id: 'SHOP-1', attempts: 2 }),
      expect.objectContaining({ id: 'SHOP-2', attempts: 1 })
    ])
  })
  const dollars = (count: number) =>
    expect.objectContaining({ totals: [{ currency: 'USD', micros: `${count}000000` }] })
  expect(await send('workEvidence.read', { view: 'report' })).toMatchObject({
    matching: 2,
    tasks: expect.arrayContaining([
      expect.objectContaining({ issues: ['SHOP-1'], cost: dollars(4) }),
      expect.objectContaining({ issues: ['SHOP-2'], cost: dollars(5) })
    ])
  })
})

it('lets the checks of a replaced pull request decide neither the outcome nor the verified work', async () => {
  const opened = (number: number) => ({
    pullRequest: { provider: 'github' as const, repo: 'shop/app', number }
  })
  commit('run-replaced', 3, '1', {}, opened(1))
  await startWorker()
  const send = (command: string, input: object) =>
    worker(command, contextFor('desktop'), { projectKey: PROJECT, ...input })
  await send('outcomes.act', { action: 'rule', rule: OUTCOME_RULE, after: 0 })
  await tick()
  await emit(1, 'closed', 'failure')
  const work = () => send('workEvidence.read', { view: 'report' })
  expect(await work()).toMatchObject({ tasks: [{ state: 'unknown', reason: 'ci-failed' }] })

  commit('run-kept', 1, '1', { startedAt: '2026-08-01T10:10:00.000Z' }, opened(2))
  vi.setSystemTime(Date.now() + 60_000)
  await tick()
  await emit(2, 'merged')
  expect(
    await send('outcomes.read', { view: 'issue', issueKey: 'quirky.issues:uid-1' })
  ).toMatchObject({ issue: { checks: 'passed' } })
  expect(await work()).toMatchObject({ tasks: [{ state: 'verified', delivery: 'merged' }] })
})
