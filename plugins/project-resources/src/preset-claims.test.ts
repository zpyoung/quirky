import { beforeEach, describe, expect, it } from 'vitest'
import { APP, PAGE, prepareResourceCommands } from './fixtures/command-caller'
import { prepareOpenedPresets, runOf, statusesOf } from './fixtures/opened-preset'
import { prepareStarts, startOf } from './fixtures/planned-start'
import { agent, preparePresets, resource, stepId, terminal } from './fixtures/saved-presets'
import type { ResourceEntry } from './resource-entry'

const mac = prepareResourceCommands()
const { host } = mac
const { inStores, saveTarget, savePreset } = preparePresets(mac)
const { shared, plan, confirm, check, sends } = prepareStarts(mac)
const { ask, preview, press, open, startTerminal, refuses } = prepareOpenedPresets(mac)

let notes: ResourceEntry
let moved: ResourceEntry
let page: ResourceEntry
beforeEach(async () => {
  notes = await saveTarget({ kind: 'project-path', path: 'notes.md', item: 'file' })
  moved = await saveTarget({ kind: 'project-path', path: 'moved.md', item: 'file' })
  page = await saveTarget({ kind: 'url', url: PAGE })
})

const forget = () => inStores(({ resources }) => resources.remove(notes.id))
const repoint = () =>
  inStores(({ bindings, resources }) => {
    resources.remove(moved.id)
    bindings.rebind(notes, moved.source, { sighting: null, revision: null }, 'relinked')
  })
/** After the gate read the store, and before anything is claimed. */
const whileLooking = (change: () => void) =>
  host.files.inspect.mockImplementationOnce(async ({ references }) => {
    change()
    return { results: references.map(() => ({ state: 'available' })) }
  })

describe.each<[string, () => void, string]>([
  ['was deleted', forget, 'preset_blocked'],
  ['points elsewhere', repoint, 'preset_changed']
])('a required file that %s while it is looked at', (_name, change, code) => {
  it('lets no tab open, and saves no run', async () => {
    const presetId = savePreset(resource(1, page), resource(2, notes, { required: true }))
    const reviewed = await preview(presetId)
    whileLooking(change)
    await refuses(press(reviewed), code)
    await refuses(ask('run', { runId: reviewed.runId }), 'preset_changed')
    expect(host.tabs.open).not.toHaveBeenCalled()
  })

  it('lets no terminal start', async () => {
    const run = await open(savePreset(resource(1, notes, { required: true }), terminal(2)))
    whileLooking(change)
    await refuses(startTerminal(run, 2), code)
    expect(host.tabs.startTerminal).not.toHaveBeenCalled()
  })

  it('lets no agent start, and ends the reviewed one', async () => {
    const guide = await shared(APP, 'https://example.com/brief')
    const run = await open(savePreset(resource(1, notes, { required: true }), agent(2)))
    const preset = { runId: runOf(run).runId, stepId: stepId(2) }
    const draft = startOf(await plan([guide], { preset }))
    whileLooking(change)
    await refuses(confirm(draft), code)
    expect(startOf(await check(draft)).state).toBe('canceled')
    expect(sends()).toBe(0)
  })
})

it('opens no further tab once a required file is deleted between two of them', async () => {
  const reviewed = await preview(
    savePreset(resource(1, notes, { required: true }), resource(2, page))
  )
  host.tabs.open.mockImplementationOnce(async () => {
    forget()
    return { status: 'opened' }
  })
  await refuses(press(reviewed), 'preset_blocked')
  expect(host.tabs.open).toHaveBeenCalledTimes(1)
  // What was opened is saved with the run.
  const { runId } = reviewed
  expect(statusesOf(await ask('run', { runId }))).toEqual(['opened', 'pending'])
})
