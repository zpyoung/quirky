import type { Invocation } from '@quirky/plugin-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  APP,
  DESKTOP,
  nextOperation,
  NOTES,
  PAGE,
  PAIRED,
  prepareResourceCommands,
  TWIN
} from './fixtures/command-caller'
import { prepareOpenedPresets, runOf, statusesOf } from './fixtures/opened-preset'
import { prepareStarts, startOf, WORKTREE } from './fixtures/planned-start'
import {
  agent,
  preparePresets,
  presetOf,
  resource,
  stepId,
  terminal
} from './fixtures/saved-presets'
import type { ResourceEntry } from './resource-entry'

const mac = prepareResourceCommands()
const { host, call } = mac
const { inStores, saveTarget, savePreset } = preparePresets(mac)
const { shared, plan, sends, check, confirm, cancel } = prepareStarts(mac)
const presets = prepareOpenedPresets(mac)
const { ask, preview, press, open, startTerminal, goOn, tryAgain, refuses, filesAre, keepTabs } =
  presets

const NOTE_PATH = 'notes.md'
let notes: ResourceEntry
let page: ResourceEntry
beforeEach(async () => {
  notes = await saveTarget({ kind: 'project-path', path: NOTE_PATH, item: 'file' })
  page = await saveTarget({ kind: 'url', url: PAGE })
})

const opens = () => host.tabs.open.mock.calls.length
const terminals = () => host.tabs.startTerminal.mock.calls.length
const edit = (presetId: string) =>
  inStores(({ presets: saved }) => {
    const before = saved.requireRevision(presetId, 1)
    saved.update(presetId, 1, { name: 'Edited', definition: before.definition })
  })
const remove = (presetId: string) => inStores(({ presets: saved }) => saved.remove(presetId, 1))
const forget = ({ id }: ResourceEntry) => inStores(({ resources }) => resources.remove(id))

describe('saving', () => {
  const savedSchema = z.object({
    ok: z.literal(true),
    value: z.object({
      status: z.string(),
      preset: z.object({ id: z.string(), name: z.string(), revision: z.number() })
    })
  })

  it('keeps one preset for one operation, and refuses to write over a newer revision', async () => {
    const operationId = nextOperation()
    const definition = presetOf(resource(1, notes), terminal(2))
    const create = () => ask('save', { operationId, name: 'Release', definition })
    const { status, preset } = savedSchema.parse(await create()).value
    expect([status, preset.revision]).toEqual(['created', 1])
    expect(savedSchema.parse(await create()).value.preset.id).toBe(preset.id)

    const change = (name: string, expectedRevision?: number) =>
      ask('save', {
        operationId: nextOperation(),
        id: preset.id,
        expectedRevision,
        name,
        definition
      })
    await refuses(change('No revision'), 'invalid_argument')
    expect(await change('Launch', 1)).toMatchObject({ ok: true, value: { status: 'updated' } })
    expect(await change('Late', 1)).toMatchObject({
      code: 'revision_conflict',
      current: { name: 'Launch', revision: 2 }
    })
    const drop = (expectedRevision: number) =>
      ask('delete', { operationId: nextOperation(), id: preset.id, expectedRevision })
    await refuses(drop(1), 'revision_conflict')
    expect(await ask('list', {})).toMatchObject({
      value: { items: [{ id: preset.id, name: 'Launch', revision: 2, entries: 2 }] }
    })
    expect(await drop(2)).toMatchObject({ ok: true, value: { status: 'deleted' } })
    expect(await ask('list', {})).toMatchObject({ value: { items: [] } })
  })

  it('names a terminal that may be open before the preset is deleted', async () => {
    const presetId = savePreset(resource(1, notes), terminal(2))
    const run = await open(presetId)
    const unresolved = async () =>
      z
        .object({ value: z.object({ unresolved: z.array(z.unknown()) }) })
        .parse(await ask('read', { id: presetId })).value.unresolved
    expect(await unresolved()).toEqual([])
    host.tabs.startTerminal.mockRejectedValue(new Error('terminal_start_failed'))
    await startTerminal(run, 2)
    expect(await unresolved()).toEqual([{ step: terminal(2), workspaceName: expect.any(String) }])
  })
})

describe('opening', () => {
  it('opens each resource once over two runs, and starts nothing by itself', async () => {
    const tabs = keepTabs()
    const presetId = savePreset(
      resource(1, notes, { required: true }),
      resource(2, page),
      terminal(3),
      agent(4)
    )
    const first = await open(presetId)
    expect(statusesOf(first)).toEqual(['opened', 'opened', 'review', 'review'])
    const second = await open(presetId)
    expect(statusesOf(second)).toEqual(['reused', 'reused', 'review', 'review'])
    expect(runOf(second).runId).not.toBe(runOf(first).runId)
    expect(tabs).toHaveLength(2)
    expect([terminals(), sends()]).toEqual([0, 0])
  })

  it('works in a folder workspace too', async () => {
    const tabs = keepTabs()
    const inFolder = await saveTarget({ kind: 'project-path', path: 'a.md', item: 'file' }, NOTES)
    const presetId = inStores(
      ({ presets: saved }) =>
        saved.create({ name: 'Notes', definition: presetOf(resource(1, inFolder)) }),
      NOTES
    )
    const shown = z
      .object({ value: z.object({ runId: z.string(), digest: z.string(), revision: z.number() }) })
      .parse(await ask('preview', { projectKey: NOTES, presetId, place: NOTES })).value
    const { runId, digest, revision } = shown
    const input = { projectKey: NOTES, presetId, place: NOTES, runId, digest, revision }
    expect(statusesOf(await ask('open', input))).toEqual(['opened'])
    expect(tabs).toHaveLength(1)
  })

  it('joins a double press, but not one for a newer revision', async () => {
    const tabs = keepTabs()
    const answer = host.tabs.open.getMockImplementation()
    const { promise, resolve } = Promise.withResolvers<void>()
    host.tabs.open.mockImplementationOnce(async (input) => {
      await promise
      return answer ? answer(input) : { status: 'opened' }
    })
    const presetId = savePreset(resource(1, page))
    const reviewed = await preview(presetId)
    const presses = [press(reviewed), press(reviewed)]
    await vi.waitFor(() => expect(opens()).toBe(1))
    edit(presetId)
    const newer = await preview(presetId)
    const later = press(newer)
    resolve()

    const [first, second] = await Promise.all(presses)
    expect(first).toEqual(second)
    expect(runOf(first)).toMatchObject({ runId: reviewed.runId, isCurrent: false })
    expect(runOf(await later)).toMatchObject({ runId: newer.runId, isCurrent: true })
    expect(statusesOf(await later)).toEqual(['reused'])
    expect(tabs).toHaveLength(1)
  })

  it('answers a repeated run from what was saved, and refuses its ID for anything else', async () => {
    const presetId = savePreset(resource(1, page))
    const reviewed = await preview(presetId)
    expect(statusesOf(await press(reviewed))).toEqual(['opened'])
    expect(statusesOf(await press(reviewed))).toEqual(['opened'])
    expect(opens()).toBe(1)
    await refuses(press({ ...reviewed, digest: 'f'.repeat(64) }), 'operation_reused')
  })

  it('asks for a new preview when it would show something else, but not for a closed tab', async () => {
    const tabs = keepTabs()
    const presetId = savePreset(resource(1, notes))
    await open(presetId)
    const reviewed = await preview(presetId)
    expect(reviewed.steps).toMatchObject([{ outcome: 'reuse', notes: [] }])
    filesAre({ [NOTE_PATH]: { state: 'changed', reason: 'edited' } })
    await refuses(press(reviewed), 'preset_changed')
    await refuses(ask('run', { runId: reviewed.runId }), 'preset_changed')
    expect(opens()).toBe(1)

    filesAre({})
    tabs.length = 0
    expect(statusesOf(await press(reviewed))).toEqual(['opened'])
  })

  it.each([
    ['edited', edit],
    ['deleted', remove]
  ])('asks for a new preview when the preset was %s', async (_name, change) => {
    const presetId = savePreset(resource(1, page))
    const reviewed = await preview(presetId)
    change(presetId)
    await refuses(press(reviewed), 'preset_changed')
    expect(opens()).toBe(0)
  })

  it('opens and saves nothing without everything that is required', async () => {
    filesAre({ [NOTE_PATH]: { state: 'missing' } })
    const presetId = savePreset(resource(1, page), resource(2, notes, { required: true }))
    const reviewed = await preview(presetId)
    expect(reviewed.isBlocked).toBe(true)
    await refuses(press(reviewed), 'preset_blocked')
    await refuses(ask('run', { runId: reviewed.runId }), 'preset_changed')
    expect(opens()).toBe(0)
  })

  it('waits until the workspace was opened once', async () => {
    host.tabs.find.mockImplementation(async ({ items }) => ({
      neverOpened: true,
      items: items.map(() => ({ state: 'absent' }))
    }))
    const reviewed = await preview(savePreset(resource(1, page)))
    expect(reviewed.neverOpened).toBe(true)
    await refuses(press(reviewed), 'workspace_not_opened')
    expect(opens()).toBe(0)
  })

  it('opens the rest around a file that is offline, and opens it later exactly once', async () => {
    const tabs = keepTabs()
    filesAre({ [NOTE_PATH]: { state: 'offline' } })
    const run = await open(savePreset(resource(1, notes), resource(2, page)))
    expect(statusesOf(run)).toEqual(['skipped/offline', 'opened'])
    expect(statusesOf(await tryAgain(run, 1))).toEqual(['skipped/offline', 'opened'])
    expect(opens()).toBe(1)
    filesAre({})
    expect(statusesOf(await tryAgain(run, 1))).toEqual(['opened', 'opened'])
    expect(statusesOf(await tryAgain(run, 1))).toEqual(['opened', 'opened'])
    expect(tabs).toHaveLength(2)
  })

  it('stops for good when the project is taken back between two steps', async () => {
    const run = await preview(savePreset(resource(1, notes), resource(2, page)))
    host.tabs.open.mockImplementationOnce(async () => {
      host.approved = [TWIN]
      host.withdrawals = { [APP]: 1 }
      return { status: 'opened' }
    })
    await expect(press(run)).rejects.toThrow('scope_denied')
    host.approved = [APP, NOTES]
    const { runId } = run
    const now = await ask('run', { runId })
    expect(statusesOf(now)).toEqual(['unknown', 'pending'])
    expect(runOf(now).isCurrent).toBe(false)
    await refuses(ask('resume', { runId }), 'preset_changed')
    await refuses(ask('resume', { runId, stepId: stepId(1) }), 'preset_changed')
    expect(opens()).toBe(1)
    expect(await ask('list', {})).toMatchObject({ value: { unfinished: [] } })
  })

  it('goes on after the worker that made the preview was stopped', async () => {
    const presetId = savePreset(resource(1, page))
    const { runId, revision, digest, place } = await preview(presetId)
    vi.resetModules()
    const later = await import('./resource-commands')
    const input = { projectKey: APP, runId, presetId, revision, digest, place }
    const reply = await later.resourceCommands['presets.open'](mac.context(), input, () => {})
    expect(statusesOf(reply)).toEqual(['opened'])
  })
})

describe('what is required, right before something is sent', () => {
  const taken = () => vi.setSystemTime(Date.now() + 20_000)

  it('is checked again before a run goes on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const steps = [resource(1, notes, { required: true }), resource(2, page)]
    host.tabs.open.mockImplementation(async () => {
      taken()
      return { status: 'opened' }
    })
    const run = await open(savePreset(...steps))
    expect(statusesOf(run)).toEqual(['opened', 'pending'])
    expect(runOf(run).isComplete).toBe(false)
    expect(await ask('list', {})).toMatchObject({
      value: { unfinished: [{ runId: runOf(run).runId, place: WORKTREE }] }
    })
    filesAre({ [NOTE_PATH]: { state: 'missing' } })
    await refuses(goOn(run), 'preset_blocked')
    filesAre({})
    const rest = await goOn(run)
    expect(statusesOf(rest)).toEqual(['opened', 'opened'])
    expect(runOf(rest).isComplete).toBe(true)
    expect(opens()).toBe(2)
  })

  it('is checked again before a terminal starts', async () => {
    const presetId = savePreset(resource(1, notes, { required: true }), terminal(2))
    const run = await open(presetId)
    expect(runOf(run).canStart).toBe(true)
    await refuses(startTerminal(run, 2, 'Another title'), 'preset_changed')
    forget(notes)
    await refuses(startTerminal(run, 2), 'preset_blocked')
    expect(terminals()).toBe(0)
  })

  it.each<[string, (presetId: string) => void, string]>([
    ['a required source is gone', () => forget(notes), 'preset_blocked'],
    ['the preset was edited', edit, 'preset_changed'],
    ['the preset was deleted', remove, 'preset_changed']
  ])('ends a reviewed agent when %s', async (_name, change, code) => {
    const guide = await shared(APP, 'https://example.com/brief')
    const presetId = savePreset(resource(1, notes, { required: true }), agent(2))
    const { runId } = runOf(await open(presetId))
    const draft = startOf(await plan([guide], { preset: { runId, stepId: stepId(2) } }))
    change(presetId)
    const { id, digest } = draft
    await refuses(call('starts.confirm', { projectKey: APP, id, digest }), code)
    expect(startOf(await check(draft)).state).toBe('canceled')
    expect(sends()).toBe(0)
  })

  it('names the newest start that ended in its review, by a person or by what changed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const guide = await shared(APP, 'https://example.com/brief')
    const steps = [resource(1, notes, { required: true }), agent(2)]
    const { runId } = runOf(await open(savePreset(...steps)))
    const preset = { runId, stepId: stepId(2) }
    const row = async () => runOf(await ask('run', { runId })).steps[1]
    const canceled = startOf(await plan([guide], { preset }))
    expect(await row()).toMatchObject({ status: 'review', start: null })
    await cancel(canceled)
    expect(await row()).toMatchObject({
      status: 'review',
      start: { id: canceled.id, state: 'canceled' }
    })

    taken()
    const refused = startOf(await plan([guide], { preset }))
    forget(notes)
    await refuses(confirm(refused), 'preset_blocked')
    expect(await row()).toMatchObject({
      status: 'review',
      start: { id: refused.id, state: 'canceled' }
    })
  })

  it('refuses an agent before the required file is open, or another agent than the step names', async () => {
    const guide = await shared(APP, 'https://example.com/brief')
    host.tabs.open.mockResolvedValueOnce({ status: 'unavailable', reason: 'offline' })
    const run = await open(savePreset(resource(1, notes, { required: true }), agent(2)))
    const preset = { runId: runOf(run).runId, stepId: stepId(2) }
    await refuses(plan([guide], { preset }), 'preset_blocked')
    await tryAgain(run, 1)
    await refuses(plan([guide], { preset, agent: 'codex' }), 'invalid_argument')
    await refuses(plan([guide], { preset: { ...preset, stepId: stepId(1) } }), 'invalid_argument')
    const draft = await plan([guide], { preset })
    expect(startOf(draft).state).toBe('draft')
    // A draft that is edited later still belongs to the preset.
    expect(draft).toMatchObject({ value: { preset } })
  })
})

describe('two runs that both offer to start something', () => {
  it('starts one terminal, and the next run finds it', async () => {
    const tabs = keepTabs()
    const presetId = savePreset(resource(1, page), terminal(2))
    const runs = [await open(presetId), await open(presetId)]
    await Promise.all(runs.map((run) => startTerminal(run, 2)))
    expect(terminals()).toBe(1)
    expect(statusesOf(await open(presetId))).toEqual(['reused', 'reused'])
    expect(tabs.filter(({ item }) => item === 'terminal')).toHaveLength(1)
  })

  it('starts one agent, and the next run finds it', async () => {
    host.sessions.launch.mockResolvedValue({
      status: 'started',
      sessionId: 'session-1',
      surface: 'chat',
      agent: 'claude',
      model: null,
      startedAt: '2026-01-01T00:00:00.000Z'
    })
    const guide = await shared(APP, 'https://example.com/brief')
    const presetId = savePreset(resource(1, page), agent(2))
    const people: Invocation[] = [DESKTOP, { ...DESKTOP, subject: 'second-window' }]
    const drafts = []
    for (const person of people) {
      const { runId } = runOf(await open(presetId))
      const input = {
        projectKey: APP,
        target: 'task',
        goal: 'Fix the login page',
        workspaceId: WORKTREE,
        agent: 'claude',
        resources: [{ id: guide.id }],
        preset: { runId, stepId: stepId(2) }
      }
      const { id, digest } = startOf(await call('starts.plan', input, person))
      drafts.push({ person, runId, confirmed: { projectKey: APP, id, digest } })
    }
    const replies = await Promise.all(
      drafts.map(({ confirmed, person }) => call('starts.confirm', confirmed, person))
    )
    expect(sends()).toBe(1)
    expect(replies.map(({ ok }) => ok).toSorted()).toEqual([false, true])
    const winner = drafts[replies.findIndex(({ ok }) => ok)]
    expect(statusesOf(await ask('run', { runId: winner?.runId }))[1]).toBe('started')

    host.sessions.inspect.mockResolvedValue({
      found: true,
      state: 'idle',
      workspaceId: WORKTREE,
      hostId: 'local',
      waitingReason: null
    })
    expect(statusesOf(await open(presetId))[1]).toBe('reused')
  })
})

describe('a paired device', () => {
  const listSchema = z.object({
    value: z.object({ places: z.array(z.looseObject({ place: z.string() })) })
  })

  it('previews without a path, a digest or anything it could open with', async () => {
    const presetId = savePreset(resource(1, notes), resource(2, page), terminal(3), agent(4))
    const list = await ask('list', {}, PAIRED)
    const [place] = listSchema.parse(list).value.places.map((one) => one.place)
    const shown = await ask('preview', { presetId, place }, PAIRED)
    expect(shown).toMatchObject({
      ok: true,
      value: {
        steps: [null, null, null, 'Claude'].map((agentName) => ({
          outcome: expect.any(String),
          agentName
        }))
      }
    })
    const text = JSON.stringify([list, shown])
    for (const secret of ['/work/app', WORKTREE, 'step_', 'run_', 'digest', 'definition']) {
      expect(text).not.toContain(secret)
    }
    await refuses(ask('preview', { presetId, place: WORKTREE }, PAIRED), 'unknown_workspace')
    await refuses(ask('preview', { presetId, place }), 'unknown_workspace')
  })

  it('can change and open nothing', async () => {
    const presetId = savePreset(resource(1, notes), terminal(2))
    const reviewed = await preview(presetId)
    const { runId, revision, digest, place } = reviewed
    const definition = presetOf(terminal(1))
    const operationId = nextOperation()
    const asked: [string, object][] = [
      ['open', { runId, presetId, revision, digest, place }],
      ['save', { operationId, name: 'Mine', definition }],
      ['delete', { operationId, id: presetId, expectedRevision: 1 }],
      ['resume', { runId }],
      [
        'startTerminal',
        { runId, stepId: stepId(2), reviewed: { workspaceId: place, title: 'Server' } }
      ],
      ['read', { id: presetId }],
      ['run', { runId }]
    ]
    for (const [command, input] of asked) {
      await refuses(ask(command, input, PAIRED), 'read_only')
    }
    expect([opens(), terminals()]).toEqual([0, 0])
  })
})
