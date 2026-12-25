import { beforeEach, describe, expect, it, vi } from 'vitest'
import { APP, PAGE, prepareResourceCommands } from './fixtures/command-caller'
import { prepareOpenedPresets, runOf, statusesOf } from './fixtures/opened-preset'
import { WORKTREE } from './fixtures/planned-start'
import { preparePresets, resource, stepId, terminal } from './fixtures/saved-presets'
import type { ResourceEntry } from './resource-entry'

const mac = prepareResourceCommands()
const { host } = mac
const { inStores, saveTarget, savePreset } = preparePresets(mac)
const { ask, open, startTerminal, goOn, tryAgain, refuses, keepTabs } = prepareOpenedPresets(mac)

const HOUR_MS = 60 * 60 * 1000
const LOST = new Error('The answer was lost')
let notes: ResourceEntry
let page: ResourceEntry
beforeEach(async () => {
  notes = await saveTarget({ kind: 'project-path', path: 'notes.md', item: 'file' })
  page = await saveTarget({ kind: 'url', url: PAGE })
})

const operationsOf = (method: 'open' | 'startTerminal') =>
  host.tabs[method].mock.calls.map(([{ operationId }]) => operationId)
const slotOf = (presetId: string, n: number) =>
  inStores(({ presetSlots }) => presetSlots.of({ presetId, workspaceKey: WORKTREE }).get(stepId(n)))

describe('a resource whose answer was lost', () => {
  it('is only looked for by itself, and asked for again by the same name', async () => {
    host.tabs.open.mockRejectedValueOnce(LOST)
    const run = await open(savePreset(resource(1, notes), resource(2, page)))
    expect(statusesOf(run)).toEqual(['unknown', 'opened'])
    expect(runOf(run).isComplete).toBe(true)
    expect(statusesOf(await goOn(run))).toEqual(['unknown', 'opened'])
    expect(host.tabs.open).toHaveBeenCalledTimes(2)

    expect(statusesOf(await tryAgain(run, 1))).toEqual(['opened', 'opened'])
    const [first, , again] = operationsOf('open')
    expect(again).toBe(first)
  })

  it('is settled by the tab that it opened after all', async () => {
    const presetId = savePreset(resource(1, notes))
    host.tabs.open.mockRejectedValueOnce(LOST)
    const run = await open(presetId)
    expect(slotOf(presetId, 1)?.state).toBe('unknown')
    host.tabs.find.mockResolvedValue({ neverOpened: false, items: [{ state: 'open' }] })
    expect(statusesOf(await goOn(run))).toEqual(['reused'])
    expect(slotOf(presetId, 1)?.state).toBe('held')
    expect(host.tabs.open).toHaveBeenCalledTimes(1)
  })

  it('is given up in time to save it, and the rest waits for the panel', async () => {
    vi.useFakeTimers()
    host.tabs.open.mockReturnValueOnce(new Promise(() => {}))
    const opening = open(savePreset(resource(1, notes), resource(2, page)))
    await vi.waitFor(() => expect(host.tabs.open).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(27_000)
    const run = await opening
    expect(statusesOf(run)).toEqual(['unknown', 'pending'])
    expect(runOf(run).isComplete).toBe(false)

    const rest = await goOn(run)
    expect(statusesOf(rest)).toEqual(['unknown', 'opened'])
    expect(runOf(rest).isComplete).toBe(true)
    // The loop asked for the page alone.
    expect(host.tabs.open.mock.calls.at(-1)).toMatchObject([{ item: { kind: 'page' } }])
    expect(host.tabs.open).toHaveBeenCalledTimes(2)
  })
})

describe('a resource that did not open', () => {
  it('keeps nothing of the request, because the host opened nothing', async () => {
    const presetId = savePreset(resource(1, notes), resource(2, page))
    host.tabs.open.mockResolvedValueOnce({ status: 'unavailable', reason: 'not_owned' })
    const run = await open(presetId)
    expect(statusesOf(run)).toEqual(['failed/not_owned', 'opened'])
    expect(slotOf(presetId, 1)).toBeUndefined()
    // Going on is for what was never tried.
    await goOn(run)
    expect(host.tabs.open).toHaveBeenCalledTimes(2)
    expect(statusesOf(await tryAgain(run, 1))).toEqual(['opened', 'opened'])
  })

  it('is not opened in this run once it points elsewhere', async () => {
    host.tabs.open.mockRejectedValueOnce(LOST)
    const run = await open(savePreset(resource(1, notes)))
    const next = await saveTarget({ kind: 'project-path', path: 'moved.md', item: 'file' })
    inStores(({ bindings, resources }) => {
      resources.remove(next.id)
      bindings.rebind(notes, next.source, { sighting: null, revision: null }, 'relinked')
    })
    await refuses(tryAgain(run, 1), 'preset_changed')
    expect(host.tabs.open).toHaveBeenCalledTimes(1)
  })
})

describe('a page that led somewhere else', () => {
  const redirected = async () => {
    host.tabs.open.mockResolvedValueOnce({ status: 'reused', elsewhere: true })
    const run = await open(savePreset(resource(1, page, { required: true }), terminal(2)))
    expect(statusesOf(run)).toEqual(['reused/elsewhere', 'review'])
    await refuses(startTerminal(run, 2), 'preset_blocked')
    return run
  }

  it('counts as open once someone accepts its tab', async () => {
    const run = await redirected()
    expect(statusesOf(await tryAgain(run, 1, 'use'))).toEqual(['reused', 'review'])
    expect(host.tabs.open).toHaveBeenCalledTimes(1)
    expect(statusesOf(await startTerminal(run, 2))).toEqual(['reused', 'started'])
    await refuses(tryAgain(run, 1, 'open'), 'invalid_argument')
  })

  it('opens beside that tab when someone asks for it', async () => {
    const run = await redirected()
    expect(statusesOf(await tryAgain(run, 1, 'open'))).toEqual(['opened', 'review'])
    const [first, second] = operationsOf('open')
    expect(second).not.toBe(first)
  })
})

describe('a terminal', () => {
  const lost = async () => {
    const presetId = savePreset(terminal(1))
    const run = await open(presetId)
    host.tabs.startTerminal.mockRejectedValueOnce(LOST)
    expect(statusesOf(await startTerminal(run, 1))).toEqual(['unknown'])
    return { presetId, run }
  }

  it('starts once for one press after another, and never from the loop', async () => {
    const run = await open(savePreset(terminal(1)))
    await goOn(run)
    await tryAgain(run, 1)
    expect(host.tabs.startTerminal).not.toHaveBeenCalled()
    const presses = [startTerminal(run, 1), startTerminal(run, 1)]
    for (const reply of await Promise.all(presses)) {
      expect(statusesOf(reply)).toEqual(['started'])
    }
    expect(statusesOf(await startTerminal(run, 1))).toEqual(['started'])
    expect(host.tabs.startTerminal.mock.calls).toEqual([
      [
        {
          projectKey: APP,
          workspaceId: WORKTREE,
          operationId: expect.stringMatching(/^preset:/),
          title: 'Server'
        }
      ]
    ])
  })

  it('is asked for again by the same name within a day, and by no other run', async () => {
    const { presetId, run } = await lost()
    host.tabs.find.mockResolvedValue({ neverOpened: false, items: [{ state: 'unknown' }] })
    const next = await open(presetId)
    expect(statusesOf(next)).toEqual(['skipped/start_unresolved'])
    await startTerminal(next, 1)
    expect(host.tabs.startTerminal).toHaveBeenCalledTimes(1)

    host.tabs.startTerminal.mockResolvedValueOnce({ status: 'exists' })
    expect(statusesOf(await tryAgain(run, 1))).toEqual(['started'])
    const [first, again] = operationsOf('startTerminal')
    expect(again).toBe(first)
  })

  it('is not asked for again after a day, when its host may have forgotten that it closed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { run } = await lost()
    vi.setSystemTime(Date.now() + 25 * HOUR_MS)
    const later = await tryAgain(run, 1)
    expect(runOf(later).steps).toMatchObject([
      { status: 'unknown', isTooOld: true, canTryAgain: false }
    ])
    expect(host.tabs.startTerminal).toHaveBeenCalledTimes(1)
  })

  it('stays closed in this run after someone closed it', async () => {
    const tabs = keepTabs()
    const presetId = savePreset(terminal(1))
    const run = await open(presetId)
    const answer = host.tabs.startTerminal.getMockImplementation()
    host.tabs.startTerminal.mockImplementationOnce(async (input) => {
      await answer?.(input)
      throw LOST
    })
    await startTerminal(run, 1)
    for (const tab of tabs) {
      tab.isOpen = false
    }
    expect(statusesOf(await goOn(run))).toEqual(['closed'])
    expect(statusesOf(await tryAgain(run, 1))).toEqual(['closed'])
    expect(statusesOf(await startTerminal(run, 1))).toEqual(['closed'])
    expect(tabs).toHaveLength(1)
    // A new run offers another one, which needs its own press.
    const next = await open(presetId)
    expect(statusesOf(next)).toEqual(['review'])
    expect(statusesOf(await startTerminal(next, 1))).toEqual(['started'])
    expect(tabs).toHaveLength(2)
  })

  it('names what was reviewed when it cannot start, and can be offered again', async () => {
    const run = await open(savePreset(terminal(1)))
    host.tabs.startTerminal.mockResolvedValueOnce({ status: 'unavailable', reason: 'offline' })
    expect(statusesOf(await startTerminal(run, 1))).toEqual(['skipped/offline'])
    expect(statusesOf(await tryAgain(run, 1))).toEqual(['review'])
    expect(host.tabs.startTerminal).toHaveBeenCalledTimes(1)
    await refuses(ask('resume', { runId: runOf(run).runId, choice: 'use' }), 'invalid_argument')
  })
})
