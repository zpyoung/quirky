// @vitest-environment happy-dom
import {
  describeRecoveryState,
  recoveryRefusalText,
  type RecoveryItemDraft,
  type RecoveryState
} from '@quirky/plugin-sdk/recovery-state'
import { RECOVERY_STATE_DRAFTS } from '@quirky/plugin-sdk/recovery-state-fixtures'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pickRecoveryLocale } from '../../plugins/pipelines/src/ui/run-recovery-locales.js'
import { openPipelinesPanel } from './helpers/pipelines-panel-document'

const { nothingWaiting, waiting } = RECOVERY_STATE_DRAFTS
const [launch] = waiting.items
const invoke = vi.fn()
let recovery: RecoveryState | undefined
let readFailure: string | null = null
let actionResult: () => unknown = () => null

function state(items: Partial<RecoveryItemDraft>[], revision = 4): RecoveryState {
  return describeRecoveryState({
    ...nothingWaiting,
    revision,
    items: items.map((item) => ({ ...launch!, ...item }))
  })
}

const lostLaunch: Partial<RecoveryItemDraft> = {
  cause: 'launch_unconfirmed',
  uncertainty: 'outcome-unknown',
  evidence: [{ kind: 'launch-receipt', id: 'pipeline:run-1:build', state: 'available' }]
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  recovery = undefined
  readFailure = null
  actionResult = () => null
  invoke.mockReset().mockImplementation(async (command, input) => {
    if (command === 'panel.projects') {
      return { projects: [{ key: 'project:service', label: 'Service' }] }
    }
    if (input.view === 'overview') {
      const runs = [{ runId: 'run-1', pipelineName: 'Feature', status: 'running' }]
      return { definitions: [], scopes: [], workstreams: { available: true }, runs: { runs } }
    }
    if (command === 'panel.action') {
      return actionResult()
    }
    if (readFailure) {
      throw new Error(readFailure)
    }
    const run = { runId: 'run-1', pipelineName: 'Feature', status: 'running', oneOff: null }
    const stage = { stageId: 'build', name: 'Build', status: 'running', attempts: 0, checks: [] }
    return input.view === 'run-recovery' ? { recovery } : { run, stages: [stage], recovery }
  })
})
afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const find = (text: string) =>
  [...document.querySelectorAll('button')].find((node) => node.textContent === text)
const shown = () => document.body.textContent
const actions = () => invoke.mock.calls.filter(([command]) => command === 'panel.action')

function button(text: string): HTMLButtonElement {
  const found = find(text)
  if (!found) {
    throw new Error(`Missing button: ${text}`)
  }
  return found
}

async function openRun() {
  openPipelinesPanel(invoke)
  await vi.waitFor(() => expect(shown()).toContain('1 runs'))
  button('Run History').click()
  document.querySelector<HTMLButtonElement>('.list-item')!.click()
  await vi.waitFor(() => expect(shown()).toContain('Build · running'))
}

it('names the pending receipt, checks it once, and drops a control that recovery overtook', async () => {
  recovery = state([lostLaunch])
  const [item] = recovery.items
  await openRun()
  expect(shown()).toContain('never heard whether it started')
  expect(shown()).toContain('Start receipt pipeline:run-1:build')
  expect(shown()).toContain('A second agent could start.')
  expect(shown()).toMatch(/Task progress: Build, running\..*Files: no commit.*Conversation: /)
  expect(find('Run the check again')).toBeUndefined()

  recovery = state([], 5)
  const text = recoveryRefusalText('stale-occurrence')
  actionResult = () => ({ status: 'refused', reason: 'stale-occurrence', text, recovery })
  button('Check again').focus()
  button('Check again').click()
  expect(button('Check again').disabled).toBe(true)
  button('Check again').click()

  await vi.waitFor(() => expect(shown()).toContain(text))
  expect(actions()).toEqual([
    [
      'panel.action',
      {
        projectKey: 'project:service',
        action: 'run.recover',
        payload: {
          runId: 'run-1',
          itemId: item!.id,
          version: item!.version,
          action: 'reconcile'
        }
      }
    ]
  ])
  expect(find('Check again')).toBeUndefined()
  expect(document.activeElement?.textContent).toBe(text)
})

it('marks what it last read as out of date while the host is away, and offers nothing', async () => {
  recovery = state([lostLaunch])
  await openRun()
  readFailure = 'The host is not connected.'
  await vi.advanceTimersByTimeAsync(10_000)

  expect(shown()).toMatch(/Last updated .+\. This may be out of date\./)
  expect(shown()).toContain('never heard whether it started')
  expect(button('Check again').disabled).toBe(true)
  expect(button('Stop pipeline').disabled).toBe(true)

  readFailure = null
  recovery = state([], 5)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(shown()).not.toContain('This may be out of date.')
  expect(shown()).not.toContain('never heard whether it started')
  expect(button('Stop pipeline').disabled).toBe(false)
})

it('removes the run once the project is taken away from this device', async () => {
  recovery = state([lostLaunch])
  await openRun()
  readFailure = 'scope_denied'
  await vi.advanceTimersByTimeAsync(10_000)

  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'You no longer have access to this run.'
  )
  expect(shown()).not.toContain('Feature')
  expect(shown()).not.toContain('pipeline:run-1:build')
})

it('shows nothing new for a run that waits on nothing, and stops only the run it shows', async () => {
  recovery = state([], 7)
  await openRun()
  expect(document.querySelector('.run-recovery')?.childNodes).toHaveLength(0)
  actionResult = () => {
    throw new Error('stale_run_revision')
  }
  button('Stop pipeline').click()

  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      recoveryRefusalText('stale-revision')
    )
  )
  expect(actions()[0]![1].payload).toEqual({ runId: 'run-1', expectedRevision: 7 })
})

it('uses the words of a newer host, and leaves stopping to the computer that runs the work', async () => {
  recovery = state([
    { cause: 'from_a_newer_host', text: 'A lock is held.', blocked: waiting.items[2]!.blocked }
  ])
  await openRun()
  expect(shown()).toContain('A lock is held.')
  expect(shown()).toContain('Stop this run from the computer it runs on.')
  expect(find('Stop pipeline')).toBeUndefined()
})

it('says when the host cannot explain a waiting run, and never asks it to', async () => {
  await openRun()
  expect(shown()).toContain("This host's Pipelines version can't explain recovery.")
  await vi.advanceTimersByTimeAsync(30_000)
  expect(invoke.mock.calls.filter(([, input]) => input.view === 'run-recovery')).toEqual([])
})

function keysOf(value: object, path = ''): string[] {
  return Object.entries(value).flatMap(([key, entry]) =>
    typeof entry === 'object' ? keysOf(entry, `${path}${key}.`) : `${path}${key}`
  )
}

it('has the same words in every language, with English causes sent by the host', () => {
  const [spanish, ...others] = ['es', 'fr', 'ja', 'ko', 'zh'].map((lang) =>
    keysOf(pickRecoveryLocale(lang)).sort()
  )
  for (const keys of others) {
    expect(keys).toEqual(spanish)
  }
  const sentByHost = /^(causes|reasons|applied|refused)\./
  expect(spanish!.filter((key) => !sentByHost.test(key))).toEqual(
    keysOf(pickRecoveryLocale('en')).sort()
  )
})
