// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context, WorkEvidenceRecord } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { WORK_EVIDENCE_FIXTURES } from '@quirky/plugin-sdk/work-evidence-fixtures'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RunHistoryFixture } from '../../plugins/evaluations/src/contracts/run-history-fixture'
import evaluations from '../../plugins/evaluations/src/worker'

const PROJECT = 'project:shop'
const { standaloneChat, interruptedAttempt, replacementAttempt, retriedBenchmark } =
  WORK_EVIDENCE_FIXTURES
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
let asked: string[]
let holdings: (readonly string[])[]
let approved: string[]
/** What the host does before it answers a list. */
let beforeList: () => Promise<void>
let beforeRead: () => void
let listed: string[]
let records: WorkEvidenceRecord[]
/** How many records one read has room for. */
let room: number
let worker: Awaited<ReturnType<typeof preparePlugin>>

beforeEach(async () => {
  // Within the time that the fixtures' traces may be kept.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-08-02T00:00:00.000Z') })
  profile = mkdtempSync(join(tmpdir(), 'evaluations-work-'))
  provider = new RunHistoryFixture()
  asked = []
  holdings = []
  approved = [PROJECT]
  beforeList = async () => {}
  beforeRead = () => {}
  listed = []
  records = [standaloneChat, interruptedAttempt]
  room = 10
  const manifest: { contributes: { commands: { id: string }[] } } = JSON.parse(
    readFileSync('plugins/evaluations/quirky-plugin.json', 'utf8')
  )
  worker = await preparePlugin(
    evaluations,
    manifest.contributes.commands.map(({ id }) => id),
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

const workEvidence: Context['workEvidence'] = {
  list: async ({ projectKey, holding }) => {
    asked.push('list')
    listed.push(projectKey)
    holdings.push(holding)
    await beforeList()
    return {
      state: 'ok',
      records: records.map(({ id }) => ({ id, revision: 'a'.repeat(64) })),
      withheld: 1,
      drop: [],
      cursor: null
    }
  },
  read: async ({ ids }) => {
    asked.push('read')
    beforeRead()
    return {
      state: 'ok',
      records: records
        .filter(({ id }) => ids.slice(0, room).includes(id))
        .map((record) => ({ revision: 'a'.repeat(64), record })),
      gone: [],
      rest: ids.slice(room)
    }
  }
}

const contextFor = (kind: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands use only the host capabilities given here.
  ({
    invocation: { kind, subject: 'owner', projectKeys: approved },
    profile: { directory: async () => ({ path: profile, generation: 'current' }) },
    projects: {
      catalog: async () => ({
        approved,
        projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: ['repo-app'] }],
        folders: [],
        worktrees: []
      })
    },
    jobs: { checkpoint: async () => ({}) },
    requests: { send: provider.send },
    workEvidence
  }) as unknown as Context

const tick = () =>
  worker('work.tick', contextFor('job'), { lease: { jobId: 'evaluations.work', token: 'lease' } })

async function open(kind = 'desktop') {
  vi.resetModules()
  host.invoke = (command, input) => worker(command, contextFor(kind), input)
  document.body.innerHTML = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
  await import('../../plugins/evaluations/src/ui/evaluations.js')
  await click('Verified work')
  await vi.waitFor(() => expect(text('Where this comes from')).not.toBe(''))
}

const text = (label: string) =>
  document.querySelector(`section[aria-label="${label}"]`)?.textContent ?? ''
const buttons = () => [...document.querySelectorAll('button')].map(({ textContent }) => textContent)
async function click(name: string) {
  const target = await vi.waitFor(() => {
    const found = [...document.querySelectorAll('button')].find(({ textContent }) =>
      textContent?.startsWith(name)
    )
    if (!found) {
      throw new Error(`No ${name} button in: ${document.body.textContent?.slice(0, 3000)}`)
    }
    return found
  })
  target.click()
}

it('asks the host for nothing until a person turns it on, and then shows every task', async () => {
  await tick()
  await open()
  expect(asked).toEqual([])
  expect(text('Where this comes from')).toContain('Quirky reads nothing about your chats')
  expect(text('Tasks')).toContain('No work here yet.')

  await click('Start reading work from chats')
  await vi.waitFor(() => expect(text('Tasks')).toContain('Verified: every check passed'))
  expect(asked).toEqual(['list', 'read'])
  expect(text('Tasks')).toContain('Unknown: interrupted')
  expect(text('Where this comes from')).toContain('held back as holdouts: 1')
  const measures = document.querySelector('dl.measures')?.textContent
  expect(measures).toContain('1 of 2')
  expect(measures).toContain('$4.00')
  expect(measures).toContain('Escaped defectsUnknownUnknown for 2 tasks')
  expect(text('Observed together')).toContain('Not the result of an experiment.')

  await tick()
  expect(asked).toEqual(['list', 'read', 'list'])

  await click('Chat · ')
  await vi.waitFor(() => expect(text('Attempts')).toContain('Attempts with a whole trace'))
})

it('shows a phone the same report without a way to change it', async () => {
  await open()
  await click('Start reading work from chats')
  await vi.waitFor(() => expect(text('Tasks')).toContain('Verified: every check passed'))
  await open('paired-device')
  expect(text('Tasks')).toContain('Unknown: interrupted')
  expect(text('Where this comes from')).toContain('Change this in the desktop app')
  for (const name of ['Stop reading', 'Read now', 'Delete what was read…']) {
    expect(buttons()).not.toContain(name)
  }
  await expect(
    worker('workEvidence.act', contextFor('paired-device'), {
      projectKey: PROJECT,
      action: 'forget',
      source: 'all'
    })
  ).rejects.toThrow('scope_denied')
})

it('answers only a person, because an agent could learn how its work is judged', async () => {
  for (const kind of ['local-cli', 'avatar', 'bot', 'plugin', 'job', 'consult']) {
    await expect(
      worker('workEvidence.read', contextFor(kind), { projectKey: PROJECT, view: 'report' })
    ).rejects.toThrow('scope_denied')
  }
})

it('imports tries of a benchmark from a file, and refuses one that says what a chat did', async () => {
  const send = (command: string, input: object) =>
    worker(command, contextFor('desktop'), { projectKey: PROJECT, ...input })
  const importFile = async (given: object[]) => {
    const file = { format: 'quirky-work-evidence', version: 1, records: given }
    await send('datasets.upload', { uploadId: 'file', index: 0, text: JSON.stringify(file) })
    return send('workEvidence.act', { action: 'import', uploadId: 'file' })
  }
  expect(await importFile([standaloneChat])).toMatchObject({ problem: 'invalid_work_file' })
  expect(await importFile(retriedBenchmark)).toEqual({
    imported: { saved: 2, duplicate: 0, conflict: 0 }
  })
  await open()
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain('never counted with real work')
  )
  expect(asked).toEqual([])
})

it('tells the host that nothing is held any more, also when a pass is under way or fails', async () => {
  const send = (command: string, input: object) =>
    worker(command, contextFor('desktop'), { projectKey: PROJECT, ...input })
  const report = () => send('workEvidence.read', { view: 'report' })
  const forget = () => send('workEvidence.act', { action: 'forget', source: 'all' })
  await send('workEvidence.act', { action: 'follow', on: true })
  await tick()
  expect(holdings.at(-1)).toEqual(['collection-1'])

  const answered = Promise.withResolvers<void>()
  beforeList = () => answered.promise
  const pass = tick()
  await vi.waitFor(() => expect(holdings).toHaveLength(3))
  const forgotten = forget()
  await vi.waitFor(async () => expect(await report()).toMatchObject({ tasks: [] }))
  answered.resolve()
  await Promise.all([pass, forgotten])
  await tick()
  expect(holdings.at(-1)).toEqual([])
  expect(await report()).toMatchObject({ source: { following: false, completedAt: null } })

  await send('workEvidence.act', { action: 'follow', on: true })
  beforeList = () => Promise.reject(new Error('The host stopped'))
  expect(await forget()).toEqual({ outcome: 'failed' })
  beforeList = async () => {}
  const failed = holdings.length
  await tick()
  await tick()
  expect(holdings.slice(failed)).toEqual([[]])
})

it('gives each project a share of the time, so a long import holds up no other one', async () => {
  approved = [PROJECT, 'project:notes']
  records = [standaloneChat, interruptedAttempt, replacementAttempt]
  room = 1
  beforeRead = () => vi.setSystemTime(Date.now() + 12_000)
  for (const projectKey of approved) {
    expect(
      await worker('workEvidence.act', contextFor('desktop'), {
        projectKey,
        action: 'follow',
        on: true
      })
    ).toEqual({ outcome: 'more' })
  }
  listed.length = 0
  await tick()
  expect(listed).toEqual(approved)
})
