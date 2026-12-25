// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { build } from 'esbuild'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  fixtureRun,
  fixtureStage,
  RunHistoryFixture
} from '../../plugins/evaluations/src/contracts/run-history-fixture'
import plugin from '../../plugins/evaluations/src/worker'

const project = 'project:digest'
const folder = 'folder:notes'
const html = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
const manifest = JSON.parse(readFileSync('plugins/evaluations/quirky-plugin.json', 'utf8'))
let script: string
let directory: string
let provider: RunHistoryFixture
let client: 'desktop' | 'paired-device'
let beforeCommand: (id: string, input: unknown) => Promise<void> | void

async function open() {
  const call = await preparePlugin(
    plugin,
    manifest.contributes.commands.map(({ id }: { id: string }) => id),
    manifest.contributes.events.map(({ on }: { on: string }) => on)
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the panel commands use only these supplied host capabilities.
  const context = {
    invocation: { kind: client, subject: 'owner', projectKeys: [project, folder] },
    profile: { directory: async () => ({ path: directory, generation: 'current' }) },
    projects: {
      catalog: async () => ({
        approved: [project, folder],
        projects: [{ id: 'digest', displayName: 'Digest', sourceRepoIds: [] }],
        folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }]
      })
    },
    requests: { send: provider.send }
  } as unknown as Context
  vi.stubGlobal('quirky', {
    commands: {
      invoke: async (id: string, input: unknown) => {
        await beforeCommand(id, input)
        return call(id, context, input)
      }
    },
    on: () => () => {},
    view: () => {}
  })
  document.body.innerHTML = html
  new Function(script)()
  await vi.waitFor(() => expect(status()).toBe('Following Pipelines.'))
}

const status = () => document.getElementById('status-line')?.textContent
const text = (label: string) =>
  document.querySelector(`section[aria-label="${label}"]`)?.textContent ?? ''
const rows = () =>
  [...document.querySelectorAll('[aria-label="Observed runs"] tbody tr')].map((row) =>
    [...row.querySelectorAll('td')].map((cell) => cell.textContent)
  )
const control = (label: string) => {
  const found = [...document.querySelectorAll('label')]
    .find((node) => node.textContent === label)
    ?.parentElement?.querySelector('select')
  if (!found) {
    throw new Error(`Missing filter: ${label}`)
  }
  return found
}
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent) === name
  )
  if (!found) {
    throw new Error(`Missing button: ${name}`)
  }
  return found
}
const choose = (label: string, value: string) => {
  const select = control(label)
  select.value = value
  select.dispatchEvent(new Event('change'))
}
const chooseProject = (key: string) => {
  const scope = document.getElementById('project-scope')
  if (!(scope instanceof HTMLSelectElement)) {
    throw new Error('Expected the project menu')
  }
  scope.value = key
  scope.dispatchEvent(new Event('change'))
}

beforeEach(async () => {
  script ??=
    (
      await build({
        entryPoints: [resolve('plugins/evaluations/src/ui/evaluations.js')],
        alias: { '@quirky/plugin-sdk/panel': resolve('src/packages/plugin-sdk/panel.js') },
        bundle: true,
        format: 'iife',
        write: false
      })
    ).outputFiles[0]?.text ?? ''
  directory = mkdtempSync(join(tmpdir(), 'evaluations-panel-'))
  provider = new RunHistoryFixture()
  client = 'desktop'
  beforeCommand = () => {}
})
afterEach(() => {
  plugin.dispose?.()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  rmSync(directory, { recursive: true, force: true })
})

it('keeps experiments out of the counts until they are chosen, then opens one with its links', async () => {
  const finished = {
    status: 'completed' as const,
    finishedAt: '2026-08-01T10:30:00.000Z',
    cost: { currency: 'USD', micros: '3000000', quality: 'reported' as const }
  }
  provider.commit(project, fixtureRun('run-delivery', { ...finished, purpose: 'delivery' }))
  provider.commit(project, fixtureRun('run-unlabelled'))
  for (const worker of ['a', 'b']) {
    provider.commit(
      project,
      fixtureRun(`run-replay-${worker}`, {
        ...finished,
        purpose: 'replay',
        parentRunId: 'run-delivery',
        parentAttempt: { stageId: 'build', attempt: 2 }
      })
    )
  }
  await open()
  await vi.waitFor(() => expect(rows()).toHaveLength(2))
  expect(text('Execution')).toContain('Runs2Completed: 1 · Running: 1 · Stopped: 0')
  expect(text('Execution')).toContain('$3.00PartialRuns with a cost: 1/2')
  expect(text('Execution')).toContain('doesn’t measure delivery quality')
  expect(text('Runs by purpose')).toContain('Delivery1No purpose recorded1Offline replay2')

  choose('Purpose', 'experiment:replay')
  await vi.waitFor(() =>
    expect(rows().map((row) => row[3])).toEqual(['Offline replay', 'Offline replay'])
  )
  button('Open Feature run run-replay-a').click()
  await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Feature'))
  expect(document.activeElement).toBe(document.querySelector('h1'))
  expect(text('Original run')).toContain('ProjectDigestRun IDrun-replay-a')
  expect(document.getElementById('view-root')?.textContent).toContain(
    'Parent runrun-delivery (build, attempt 2)'
  )
  expect(text('Build')).toContain('example-model')
  expect(document.getElementById('view-root')?.textContent).toContain(
    'Usage coveragePipelines reports no gaps'
  )

  button('run-delivery').click()
  await vi.waitFor(() => expect(text('Original run')).toContain('Run IDrun-delivery'))
  expect(document.getElementById('view-root')?.textContent).toContain('run-replay-b')
  button('Back to Overview').click()
  await vi.waitFor(() => expect(rows()).toHaveLength(2))
  expect(control('Purpose').value).toBe('experiment:replay')
})

it('says what is missing when details were cut short and when Pipelines goes away', async () => {
  const [session] = fixtureStage().sessions
  if (!session) {
    throw new Error('Expected a fixture session')
  }
  provider.commit(project, fixtureRun('run-long'), [
    fixtureStage({ sessions: Array.from({ length: 50 }, () => session) })
  ])
  await open()
  await vi.waitFor(() =>
    expect(text('Execution')).toContain('Runs with missing or incomplete details: 1')
  )
  expect(text('Execution')).toContain('InterventionsUnknown')
  provider.unavailable = 'not_enabled'
  button('Refresh').click()
  await vi.waitFor(() => expect(status()).toContain('Pipelines is not enabled.'))
  expect(rows()).toHaveLength(1)
  button('Open Feature run run-long').click()
  await vi.waitFor(() => expect(text('Build')).toContain('so some may be missing'))
  expect(document.getElementById('view-root')?.textContent).toContain('Usage coverageUnknown')

  provider.unavailable = null
  button('Refresh').click()
  await vi.waitFor(() => expect(status()).toBe('Following Pipelines.'))
  provider.unavailable = 'incompatible'
  button('Refresh').click()
  await vi.waitFor(() => expect(status()).toContain('doesn’t offer run history'))
})

it('keeps the keyboard position and table scroll when new runs arrive or a control changes', async () => {
  provider.commit(project, fixtureRun('run-1'))
  await open()
  await vi.waitFor(() => expect(rows()).toHaveLength(1))
  const table = () => document.querySelector('div[aria-label="Observed runs"]')
  const before = table()
  if (!(before instanceof HTMLElement)) {
    throw new Error('Expected the runs table')
  }
  before.focus()
  before.scrollLeft = 120
  provider.commit(project, fixtureRun('run-2'))
  button('Refresh').click()
  await vi.waitFor(() => expect(rows()).toHaveLength(2))
  expect(document.activeElement).toBe(table())
  expect(table()?.scrollLeft).toBe(120)

  button('Pause observation').focus()
  button('Pause observation').click()
  await vi.waitFor(() => expect(status()).toContain('Observation is paused.'))
  expect(document.activeElement).toBe(button('Resume observation'))
})

it('deletes only the chosen project after a second press, and leaves observation paused', async () => {
  provider.commit(project, fixtureRun('run-1'))
  provider.commit(folder, fixtureRun('run-1'))
  await open()
  await vi.waitFor(() => expect(rows()).toHaveLength(1))
  button('Delete stored runs…').click()
  await vi.waitFor(() => expect(document.activeElement).toBe(button('Cancel')))
  button('Delete stored runs').click()
  await vi.waitFor(() => expect(status()).toContain('Observation is paused.'))
  expect(rows()).toHaveLength(0)

  chooseProject(folder)
  await vi.waitFor(() => expect(rows()).toHaveLength(1))
})

it('ignores a failure from the project that was open before', async () => {
  provider.commit(folder, fixtureRun('run-1'))
  await open()
  let fail = (_error: Error) => {}
  const slow = new Promise<void>((_resolve, reject) => {
    fail = reject
  })
  beforeCommand = (id, input) =>
    id === 'panel.read' && JSON.stringify(input).includes(project) ? slow : undefined
  chooseProject(project)
  chooseProject(folder)
  await vi.waitFor(() => expect(rows()).toHaveLength(1))
  fail(new Error('scope_denied'))
  await new Promise((resolve) => setTimeout(resolve))
  expect(status()).toBe('Following Pipelines.')
})

it('lets a phone read runs but not change what is stored', async () => {
  client = 'paired-device'
  provider.commit(project, fixtureRun('run-1'))
  await open()
  await vi.waitFor(() => expect(rows()).toHaveLength(1))
  expect(text('Stored data')).toContain('in the desktop app on that computer')
  expect(document.querySelector('.destructive')).toBeNull()
})
