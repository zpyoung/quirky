import type { FileReferenceInspection } from '@quirky/plugin-sdk'
import { PINNED_VIEW } from '@quirky/plugin-sdk/resource-views-fixtures'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NOTES, PAGE, prepareResourceCommands } from './fixtures/command-caller'
import { prepareStarts, startOf, WORKTREE } from './fixtures/planned-start'
import { agent, preparePresets, resource, stepId, terminal } from './fixtures/saved-presets'
import {
  digestOfPreview,
  isBlocked,
  RESOLVE_MS,
  resolveSteps,
  savedSteps,
  type ResolvedStep
} from './preset-resolution'
import type { ResourceEntry } from './resource-entry'
import { recordSource } from './resource-target'
import type { StartRow } from './store/start-store'
import type { PresetStep } from './workspace-preset'

const mac = prepareResourceCommands()
const { host, context } = mac
const { inStores, saveTarget, fill } = preparePresets(mac)
const { plan, shared } = prepareStarts(mac)

const PROJECT = 'project:app'
const SIBLING = 'worktree:repo-app::/work/app-2'
const PLACE = { presetId: 'pst_1', workspaceKey: WORKTREE }
const LIVE = {
  kind: 'live',
  address: {
    version: 1,
    hostId: 'local',
    projectKey: PROJECT,
    provider: 'quirky.pipelines',
    type: 'run-delivery',
    key: 'run_7f3a',
    keyspace: 1,
    schema: 1
  }
}
const file = (path: string, more: object = {}) =>
  saveTarget({ kind: 'project-path', path, item: 'file', ...more })

const resolve = (steps: PresetStep[], workspaceId = WORKTREE) =>
  resolveSteps(
    context(),
    { projectKey: PROJECT, workspaceId },
    inStores((stores) => savedSteps(stores, { ...PLACE, workspaceKey: workspaceId }, steps))
  )
const said = ({ outcome, reason, notes }: ResolvedStep) => [outcome, reason, ...notes]
const outcomes = async (...steps: PresetStep[]) => (await resolve(steps)).steps.map(said)

type TabState = Awaited<ReturnType<typeof host.tabs.find>>['items'][number]
/** What the workspace answers for every tab it is asked about. */
const tabsAre = (tab: TabState, neverOpened = false) =>
  host.tabs.find.mockImplementation(async ({ items }) => ({
    neverOpened,
    items: items.map(() => tab)
  }))
/** What stands at a path. Everything else is there and as it was. */
const filesAre = (byPath: Record<string, FileReferenceInspection>) =>
  host.files.inspect.mockImplementation(async ({ references }) => ({
    results: references.map(({ place }) =>
      'path' in place && byPath[place.path] ? byPath[place.path]! : { state: 'available' }
    )
  }))

beforeEach(() => {
  host.worktrees = [
    { id: 'repo-app::/work/app', repoId: 'repo-app', projectId: 'app' },
    { id: 'repo-app::/work/app-2', repoId: 'repo-app', projectId: 'app' }
  ]
})

describe('a file', () => {
  it.each<[string, FileReferenceInspection, unknown[]]>([
    ['is as it was', { state: 'available' }, ['open', null]],
    ['was edited', { state: 'changed', reason: 'edited' }, ['open', null, 'changed']],
    ['has other lines', { state: 'changed', reason: 'lines' }, ['open', null, 'changed']],
    ['was replaced', { state: 'changed', reason: 'replaced' }, ['missing', 'replaced']],
    ['is gone', { state: 'missing' }, ['missing', 'source_missing']],
    ['is on another branch', { state: 'missing', reason: 'branch' }, ['missing', 'source_missing']],
    ['leads out', { state: 'changed', reason: 'outside' }, ['missing', 'source_missing']],
    ['is there twice', { state: 'ambiguous' }, ['missing', 'ambiguous']],
    ['is on a disk that is away', { state: 'offline' }, ['skipped', 'offline']],
    ['is over SSH', { state: 'unsupported', reason: 'remote' }, ['skipped', 'remote']],
    ['is too large to compare', { state: 'unsupported', reason: 'too_large' }, ['open', null]],
    ['may hold secrets', { state: 'unsupported', reason: 'secret' }, ['open', null]],
    ["can't be checked at all", { state: 'unsupported' }, ['skipped', 'unsupported']]
  ])('that %s', async (_name, inspection, outcome) => {
    const doc = await file('plan.md')
    filesAre({ 'plan.md': inspection })
    expect(await outcomes(resource(1, doc))).toEqual([outcome])
  })

  it('is looked for in the chosen workspace, whichever one it was saved in', async () => {
    host.files.inspect.mockResolvedValue({ results: [{ state: 'available', seen: 'seen-1' }] })
    const doc = await file('plan.md')
    host.files.inspect.mockReset().mockImplementation(async ({ references }) => ({
      results: references.map(({ place }) =>
        'path' in place && place.kind === 'workspace' && place.workspaceId === SIBLING
          ? { state: 'changed', reason: 'edited' }
          : { state: 'available' }
      )
    }))
    expect((await resolve([resource(1, doc)])).steps.map(said)).toEqual([['open', null]])
    expect((await resolve([resource(1, doc)], SIBLING)).steps.map(said)).toEqual([
      ['open', null, 'changed']
    ])
    const reference = {
      place: { kind: 'workspace', workspaceId: SIBLING, path: 'plan.md' },
      item: 'file',
      known: 'seen-1'
    }
    expect(host.files.inspect).toHaveBeenLastCalledWith({
      projectKey: PROJECT,
      references: [{ place: { ...reference.place, path: '.' } }, reference]
    })
    expect(host.tabs.find).toHaveBeenLastCalledWith({
      projectKey: PROJECT,
      workspaceId: SIBLING,
      items: [{ item: { kind: 'file', reference } }]
    })
  })

  it('of one worktree is skipped in every other', async () => {
    const doc = await saveTarget({
      kind: 'workspace-path',
      workspaceKey: SIBLING,
      path: 'plan.md',
      item: 'file'
    })
    expect(await outcomes(resource(1, doc))).toEqual([['skipped', 'other_workspace']])
    expect((await resolve([resource(1, doc)], SIBLING)).steps.map(said)).toEqual([['open', null]])
  })
})

it('works the same in a folder, which has no worktree', async () => {
  const doc = await saveTarget({ kind: 'project-path', path: 'plan.md', item: 'file' }, NOTES)
  const place = { presetId: PLACE.presetId, workspaceKey: NOTES }
  const steps = [resource(1, doc), terminal(2), agent(3)]
  const saved = inStores((stores) => savedSteps(stores, place, steps), NOTES)
  const found = await resolveSteps(context(), { projectKey: NOTES, workspaceId: NOTES }, saved)
  expect(found.steps.map(said)).toEqual([
    ['open', null],
    ['permission', null],
    ['permission', null]
  ])
  expect(host.tabs.find).toHaveBeenCalledWith(
    expect.objectContaining({ projectKey: NOTES, workspaceId: NOTES })
  )
})

it.each<[string, TabState, unknown[]]>([
  ['open', { state: 'open' }, ['reuse', null]],
  ['showing something else', { state: 'open', elsewhere: true }, ['reuse', null, 'elsewhere']],
  ['not open', { state: 'absent' }, ['open', null]],
  ['not known', { state: 'unknown' }, ['open', null, 'unsure']],
  ['without a window', { state: 'unknown', reason: 'no_window' }, ['skipped', 'no_window']]
])('says what happens to a tab that is %s', async (_name, tab, outcome) => {
  const doc = await file('plan.md')
  const page = await saveTarget({ kind: 'url', url: PAGE })
  tabsAre(tab)
  expect(await outcomes(resource(1, doc), resource(2, page))).toEqual([outcome, outcome])
})

it('names the earlier tab of a step until its resource points elsewhere', async () => {
  const page = await saveTarget({ kind: 'url', url: PAGE })
  const slot = fill(PLACE, resource(1, page))
  const asked = () => host.tabs.find.mock.calls.flatMap(([{ items }]) => items)
  await resolve([resource(1, page)])
  const item = { kind: 'page', url: PAGE }
  expect(asked()).toEqual([{ item, operationId: slot.operationId }])

  const next = await saveTarget({ kind: 'url', url: `${PAGE}/2` })
  inStores(({ bindings, resources }) => {
    resources.remove(next.id)
    bindings.rebind(page, next.source, { sighting: null, revision: null }, 'relinked')
  })
  host.tabs.find.mockClear()
  expect(await outcomes(resource(1, page))).toEqual([['open', null, 'rebound']])
  expect(asked()).toEqual([{ item: { kind: 'page', url: `${PAGE}/2` } }])
})

it('says that a resource was deleted, and goes on with the rest', async () => {
  const page = await saveTarget({ kind: 'url', url: PAGE })
  const doc = await file('plan.md')
  inStores(({ resources }) => resources.remove(page.id))
  expect(await outcomes(resource(1, page), resource(2, doc))).toEqual([
    ['missing', 'deleted'],
    ['open', null]
  ])
})

describe('a dashboard', () => {
  it.each([
    ['not_enabled', ['skipped', 'provider_off']],
    ['not_provided', ['skipped', 'provider_off']],
    ['wrong_host', ['skipped', 'provider_off']],
    ['unsupported_version', ['skipped', 'unsupported']],
    ['unsupported_client', ['skipped', 'unsupported']],
    ['missing', ['missing', 'source_missing']],
    ['replaced', ['missing', 'replaced']],
    ['provider_failed', ['skipped', 'no_answer']]
  ] as const)('whose host says %s', async (reason, outcome) => {
    const run = await saveTarget(LIVE)
    host.liveResources.open.mockResolvedValue({ status: 'unavailable', reason })
    expect(await outcomes(resource(1, run))).toEqual([outcome])
  })

  it('of a type that this version never reads is not asked for', async () => {
    const other = { ...LIVE, address: { ...LIVE.address, type: 'run-cost' } }
    expect(await outcomes(resource(1, await saveTarget(other)))).toEqual([
      ['skipped', 'unsupported']
    ])
    expect(host.liveResources.open).not.toHaveBeenCalled()
  })

  const { granted, removed } = PINNED_VIEW
  const withheld = granted.sources.map((source) => ({
    ...source,
    state: 'unavailable' as const,
    reason: 'not_permitted' as const,
    records: []
  }))
  it.each([
    ['can be read', granted, ['show', null]],
    ['was removed', removed, ['missing', 'source_missing']],
    ['has nothing to show', { ...granted, sources: withheld }, ['skipped', 'provider_off']]
  ])('that is a saved view and %s', async (_name, answer, outcome) => {
    const { pluginKey, type: recordType, id: recordId, revision } = PINNED_VIEW.pin
    const view = inStores(({ resources }) => {
      const source = recordSource({
        pluginKey,
        recordType,
        recordId,
        recordRevision: revision,
        name: 'Costs'
      })
      const saved = resources.save({ source, label: null, provenance: { savedFrom: 'desktop' } })
      return resources.require(saved.subjectId)
    })
    host.resourceViews.open.mockResolvedValue(answer)
    expect(await outcomes(resource(1, view))).toEqual([outcome])
    expect(host.resourceViews.open).toHaveBeenCalledExactlyOnceWith({
      projectKey: PROJECT,
      view: PINNED_VIEW.reference
    })
  })

  it('is read with at most three others at once', async () => {
    let open = 0
    let most = 0
    host.liveResources.open.mockImplementation(async () => {
      most = Math.max(most, ++open)
      await new Promise((done) => setTimeout(done, 1))
      open -= 1
      return { status: 'unavailable', reason: 'provider_failed' }
    })
    const runs: ResourceEntry[] = []
    for (let n = 0; n < 9; n += 1) {
      runs.push(await saveTarget({ ...LIVE, address: { ...LIVE.address, key: `run_${n}` } }))
    }
    const found = await outcomes(...runs.map((run, index) => resource(index, run)))
    expect(found).toHaveLength(9)
    expect(most).toBe(4)
  })
})

describe('a terminal', () => {
  it.each<[string, TabState, unknown[]]>([
    ['is open', { state: 'open' }, ['reuse', null]],
    ['was closed', { state: 'closed' }, ['permission', null]],
    ['never came', { state: 'absent' }, ['permission', null]],
    ["can't be told", { state: 'unknown' }, ['skipped', 'start_unresolved']]
  ])('that %s after it was asked for', async (_name, tab, outcome) => {
    const { operationId } = fill(PLACE, terminal(1))
    tabsAre(tab)
    expect(await outcomes(terminal(1))).toEqual([outcome])
    expect(host.tabs.find.mock.calls[0]?.[0].items).toEqual([
      { item: { kind: 'terminal' }, operationId }
    ])
  })

  it('that nobody asked for needs a permission, whatever the workspace answers', async () => {
    tabsAre({ state: 'unknown' })
    expect(await outcomes(terminal(1))).toEqual([['permission', null]])
    tabsAre({ state: 'absent', reason: 'no_window' })
    expect(await outcomes(terminal(1))).toEqual([['skipped', 'no_window']])
  })
})

it.each<[string, FileReferenceInspection, unknown[]]>([
  ['over SSH', { state: 'unsupported', reason: 'remote' }, ['skipped', 'remote']],
  ['on a disk that is away', { state: 'offline' }, ['skipped', 'offline']],
  ['without its folder', { state: 'missing' }, ['missing', 'source_missing']]
])('offers no terminal and no agent in a workspace %s', async (_name, inspection, outcome) => {
  filesAre({ '.': inspection })
  expect(await outcomes(terminal(1), agent(2))).toEqual([outcome, outcome])
  // One that is open there already is still found.
  fill(PLACE, terminal(1))
  tabsAre({ state: 'open' })
  expect(await outcomes(terminal(1))).toEqual([['reuse', null]])
})

describe('an agent', () => {
  type Status = Pick<StartRow, 'status' | 'worker' | 'reference'>
  /** A start as it is saved, whichever way it got there. */
  async function held(change: Status) {
    const { id } = startOf(await plan([await shared()]))
    inStores(({ starts, presetSlots }) => {
      starts.change(starts.require(id, 'owner'), change)
      presetSlots.claimForStart(PLACE, stepId(1), null, id)
    })
  }
  const started: Status = { status: 'applied', worker: 'started', reference: 'session-1' }
  const session = (state: 'active' | 'idle' | 'waiting' | 'ended') => ({
    found: true,
    state,
    workspaceId: WORKTREE,
    hostId: 'local',
    waitingReason: null
  })

  it.each<[Status, unknown[]]>([
    [{ status: 'canceled', worker: null, reference: null }, ['permission', null]],
    [{ status: 'refused', worker: null, reference: null }, ['permission', null]],
    [{ status: 'sending', worker: null, reference: null }, ['skipped', 'start_unresolved']],
    [{ status: 'unknown', worker: null, reference: null }, ['skipped', 'start_unresolved']],
    [{ ...started, worker: 'stopped' }, ['permission', null]]
  ])('with the start %o is judged without asking for a session', async (status, outcome) => {
    await held(status)
    expect(await outcomes(agent(1))).toEqual([outcome])
    expect(host.sessions.inspect).not.toHaveBeenCalled()
  })

  it.each([
    ['active', ['reuse', null]],
    ['idle', ['reuse', null]],
    ['waiting', ['reuse', null]],
    ['ended', ['permission', null]],
    ['asleep', ['reuse', null]]
  ] as const)('that started and is %s', async (state, outcome) => {
    await held(started)
    host.sessions.inspect.mockResolvedValue(
      state === 'asleep' ? { ...session('ended'), asleep: true } : session(state)
    )
    expect(await outcomes(agent(1))).toEqual([outcome])
    expect(host.sessions.inspect).toHaveBeenCalledExactlyOnceWith({
      projectKey: PROJECT,
      sessionId: 'session-1'
    })
  })

  it("is never offered again while its host can't find it", async () => {
    await held(started)
    const unresolved = [['skipped', 'start_unresolved']]
    expect(await outcomes(agent(1))).toEqual(unresolved)
    host.sessions.inspect.mockRejectedValue(new Error('offline'))
    expect(await outcomes(agent(1))).toEqual(unresolved)
  })

  it('is offered only where its host can start it that way', async () => {
    expect(await outcomes(agent(1), agent(2, { agent: 'gone' }))).toEqual([
      ['permission', null],
      ['skipped', 'agent_unavailable']
    ])
    expect(
      await outcomes(
        agent(1, { target: 'investigation' }),
        agent(2, { target: 'investigation', agent: 'codex' })
      )
    ).toEqual([
      ['permission', null],
      ['skipped', 'agent_unavailable']
    ])
    host.sessions.agents.mockRejectedValue(new Error('peer_offline'))
    expect(await outcomes(agent(1))).toEqual([['skipped', 'no_answer']])
  })
})

it('gives everyone ten seconds together, and goes on without the late ones', async () => {
  const doc = await file('plan.md')
  const page = await saveTarget({ kind: 'url', url: PAGE })
  const runs = await saveTarget(LIVE)
  vi.useFakeTimers()
  host.liveResources.open.mockReturnValue(new Promise(() => {}))
  host.sessions.agents.mockReturnValue(new Promise(() => {}))
  const find = host.tabs.find.getMockImplementation()!
  host.tabs.find.mockImplementation(async (input) =>
    input.items.some(({ item }) => item.kind === 'page') ? new Promise(() => {}) : find(input)
  )
  let isDone = false
  const found = outcomes(resource(1, doc), resource(2, page), resource(3, runs), agent(4))
  void found.finally(() => {
    isDone = true
  })
  await vi.advanceTimersByTimeAsync(9999)
  expect(isDone).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(await found).toEqual([
    ['open', null],
    ['open', null, 'unsure'],
    ['skipped', 'no_answer'],
    ['skipped', 'no_answer']
  ])
})

it("calls what is on a disk that doesn't answer offline, and nothing else", async () => {
  const doc = await file('plan.md')
  const page = await saveTarget({ kind: 'url', url: PAGE })
  tabsAre({ state: 'absent' })
  vi.useFakeTimers()
  host.files.inspect.mockReturnValue(new Promise(() => {}))
  const found = outcomes(resource(1, doc), resource(2, page), terminal(3))
  await vi.advanceTimersByTimeAsync(RESOLVE_MS)
  expect(await found).toEqual([
    ['skipped', 'offline'],
    ['open', null],
    ['skipped', 'offline']
  ])
})

it('ends when the access to the project is gone', async () => {
  const doc = await file('plan.md')
  host.tabs.find.mockRejectedValue(new Error('scope_denied'))
  await expect(resolve([resource(1, doc)])).rejects.toThrow('scope_denied')
})

it('says when a workspace was never opened, even for a preset without tabs', async () => {
  tabsAre({ state: 'absent' }, true)
  expect(await resolve([agent(1)])).toMatchObject({ neverOpened: true })
})

describe('what was seen', () => {
  const digest = async (...steps: PresetStep[]) =>
    digestOfPreview({ ...PLACE, revision: 1, withdrawals: 0, steps: (await resolve(steps)).steps })

  it('stays the same when a tab was opened since, but not when a note is new', async () => {
    const doc = await file('plan.md')
    const before = await digest(resource(1, doc))
    tabsAre({ state: 'open' })
    expect(await digest(resource(1, doc))).toBe(before)
    filesAre({ 'plan.md': { state: 'changed', reason: 'edited' } })
    expect(await digest(resource(1, doc))).not.toBe(before)
    filesAre({ 'plan.md': { state: 'missing' } })
    expect(await digest(resource(1, doc))).not.toBe(before)
  })

  it('is about one approval of the project and one version of the preset', async () => {
    const { steps } = await resolve([terminal(1)])
    const digests = [
      { revision: 1, withdrawals: 0 },
      { revision: 2, withdrawals: 0 },
      { revision: 1, withdrawals: 1 }
    ].map((more) => digestOfPreview({ ...PLACE, ...more, steps }))
    expect(new Set(digests).size).toBe(3)
  })
})

it('is stopped by a required step that is not there, and by nothing else', async () => {
  const doc = await file('plan.md')
  const isStopped = async (...steps: PresetStep[]) => isBlocked(await resolve(steps))
  filesAre({ 'plan.md': { state: 'missing' } })
  expect(await isStopped(resource(1, doc))).toBe(false)
  expect(await isStopped(resource(1, doc, { required: true }))).toBe(true)
  filesAre({ 'plan.md': { state: 'offline' } })
  expect(await isStopped(resource(1, doc, { required: true }))).toBe(true)
  const required = [terminal(2, { required: true }), agent(3, { required: true })]
  expect(await isStopped(...required)).toBe(false)
  // It may have started, so what it stands for isn't missing.
  fill(PLACE, terminal(2))
  tabsAre({ state: 'unknown' })
  expect(await isStopped(...required)).toBe(false)
})
