// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decisionReasons } from './decision-reasons.js'
import { experimentsPanel } from './experiments-panel.js'
import { runValues } from './run-values.js'
import runTexts from './translations.json'
import experimentTexts from './translations-experiments.json'
import reasonTexts from './translations-reasons.json'

const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: Record<string, unknown>): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: (command: string, input: Record<string, unknown>) => host.invoke(command, input)
}))

const messages = new Map(
  Object.entries({ ...runTexts.en, ...reasonTexts.en, ...experimentTexts.en })
)
const t = (key: string, values: Record<string, unknown> = {}) =>
  (messages.get(key) ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
const has = (key: string) => messages.has(key)

const arm = (id: string) => ({ id, name: `Setup ${id}`, setup: `Use ${id}.` })
const experiment = {
  experimentId: 'one',
  name: 'Shorter prompt',
  purpose: 'search',
  isSample: false,
  createdAt: 1,
  attempts: 4,
  done: 0,
  tested: 0,
  folders: 2,
  state: 'attempts'
}
const folder = (number: number) => {
  const workspaceId = `w${number}`
  const path = `/profile/attempts/${workspaceId}/repository`
  const task = `Fix number ${number}.`
  return { workspaceId, path, phase: 'open', arm: 'a', number, task, isWholeTask: true }
}
let folders: (Omit<ReturnType<typeof folder>, 'path'> & { path: string | null })[]
let acts: Record<string, unknown>[]
let answers: Record<string, unknown>
let status: string

beforeEach(() => {
  document.body.innerHTML = '<div id="results"></div>'
  folders = [folder(1), folder(2)]
  acts = []
  answers = {}
  status = ''
  host.invoke = async (command, input) => {
    if (command === 'experiments.act') {
      acts.push(input)
      return answers[String(input.action)] ?? { experimentId: 'one' }
    }
    if (input.view === 'list') {
      return { counts: { open: 1, ended: 0 }, folders: 2, experiments: [experiment] }
    }
    return input.view === 'folders'
      ? {
          experiment,
          arms: [arm('a'), arm('b')],
          asksForRepairs: false,
          environment: 'macOS 26',
          providers: 'Model 5',
          folders
        }
      : {
          experiment,
          plan: {
            name: 'Shorter prompt',
            purpose: 'search',
            intendedChange: 'Shorter?',
            author: { kind: 'user', id: 'owner' },
            taskClass: 'review',
            risk: 'low',
            baseline: arm('a'),
            candidates: [arm('b')],
            sharedSettings: 'Same',
            metrics: [{ id: 'cost', role: 'primary' }],
            constraints: ['clean-controls-pass'],
            repetitions: 1,
            confidence: 0.95,
            minimumEvidence: { units: 2, maximumOmittedShare: 0 },
            limits: { costMicros: 5_000_000 },
            trialTimeoutMs: 60_000,
            environment: 'macOS 26',
            providers: 'Model 5'
          },
          approval: { by: 'owner', at: 1 },
          preview: null,
          results: null,
          scoresWhatIsThere: false,
          foldersElsewhere: 3
        }
  }
})
afterEach(() => vi.restoreAllMocks())

const text = () => document.body.textContent ?? ''
const buttons = (name: string) =>
  [...document.querySelectorAll('button')].filter(({ textContent }) => textContent === name)
const press = (name: string, index = 0) => {
  const found = buttons(name).at(index)
  if (!found) {
    throw new Error(`No ${name} in: ${text()}`)
  }
  found.click()
}
function type(id: string, value: string | boolean) {
  const control = document.getElementById(id)
  if (control instanceof HTMLInputElement && typeof value === 'boolean') {
    control.checked = value
  } else if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) {
    control.value = String(value)
  } else {
    throw new TypeError(`No field ${id}`)
  }
  control.dispatchEvent(new Event('change'))
}
const valueOf = (id: string) => {
  const control = document.getElementById(id)
  return control instanceof HTMLInputElement ? control.value : null
}

async function openFolderPage() {
  const panel = experimentsPanel({
    t,
    has,
    ...decisionReasons({ t, has }),
    language: 'en',
    values: runValues({ t, language: 'en' }),
    state: { section: 'experiments', projectKey: 'project:shop' },
    say: (message: string) => (status = message),
    draw: (nodes: Node[]) => document.getElementById('results')?.replaceChildren(...nodes),
    explain: (error: unknown) => {
      throw error
    },
    openRun: () => {},
    openCase: () => {}
  })
  await panel.show()
  press('Shorter prompt')
  await vi.waitFor(() => expect(text()).toContain('Open folders in other projects: 3.'))
  press('Show folders')
  await vi.waitFor(() => expect(text()).toContain('Attempt 1: Setup a'))
}

it('sends an amount that nobody entered as unknown, and never a wrong one', async () => {
  await openFolderPage()
  press('Take results')
  expect(status).toBe('Mark at least one folder as done.')
  type('isDone-w1', true)
  type('cost-w1', 'free')
  press('Take results')
  expect(status).toContain('say whether it had a new session')
  type('isNewSession-w1', 'yes')
  press('Take results')
  expect(status).toContain('enter plain numbers')
  expect(acts).toEqual([])

  type('cost-w1', '0,25')
  type('hasProviders-w1', true)
  answers['take-results'] = { experimentId: 'one', taken: 1, refused: [] }
  press('Take results')
  await vi.waitFor(() => expect(status).toBe('Results taken: 1.'))
  expect(acts).toEqual([
    {
      projectKey: 'project:shop',
      action: 'take-results',
      experimentId: 'one',
      results: [
        {
          workspaceId: 'w1',
          ended: 'answered',
          durationMs: null,
          spend: { currency: 'USD', micros: 250_000 },
          isNewSession: true,
          environment: null,
          providers: 'Model 5',
          repair: null
        }
      ]
    }
  ])
})

it('keeps what is typed for the other folders, and says why a result was refused', async () => {
  await openFolderPage()
  type('isDone-w1', true)
  type('isNewSession-w1', 'yes')
  type('minutes-w2', '12')
  answers['take-results'] = {
    experimentId: 'one',
    taken: 0,
    refused: [{ workspaceId: 'w1', problem: 'submission_too_large', detail: null }]
  }
  press('Take results')
  await vi.waitFor(() => expect(status).toContain('too large to save. The folder is still there'))
  expect(valueOf('minutes-w2')).toBe('12')
})

it('closes a folder only after a second question', async () => {
  await openFolderPage()
  press('Close folder')
  expect(text()).toContain('Work that you haven’t taken will be deleted.')
  press('Go back')
  expect(text()).not.toContain('will be deleted.')
  expect(acts).toEqual([])
  press('Close folder')
  press('Close folder')
  await vi.waitFor(() =>
    expect(acts).toMatchObject([{ action: 'close-folder', workspaceId: 'w1' }])
  )
})

it('says that a folder is gone, and asks for nothing about it', async () => {
  folders = [{ ...folder(1), path: null }]
  await openFolderPage()
  expect(text()).toContain('The folder is gone. This attempt has no result.')
  expect(document.getElementById('isDone-w1')).toBeNull()
  expect(buttons('Take results')).toEqual([])
})

it('copies the whole task, the folder and the setup of each attempt', async () => {
  folders = [{ ...folder(1), task: 'Fix', isWholeTask: false }]
  const { invoke } = host
  host.invoke = async (command, input) =>
    input.view === 'task'
      ? input.offset === 0
        ? { text: 'Fix every', nextOffset: 9 }
        : { text: ' caller.', nextOffset: null }
      : invoke(command, input)
  folders.push(folder(2))
  await openFolderPage()
  let copied = ''
  Object.assign(document, {
    execCommand: () => {
      copied = document.querySelector('textarea')?.value ?? ''
      return true
    }
  })
  press('Copy list')
  await vi.waitFor(() => expect(status).toBe('List copied.'))
  expect(copied).toContain('Folder: /profile/attempts/w1/repository')
  expect(copied).toContain('How to work: Use a.')
  expect(copied).toContain('Task: Fix every caller.')
  expect(document.querySelector('textarea')).toBeNull()
})
