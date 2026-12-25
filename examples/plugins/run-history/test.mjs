import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { PINNED_VIEW, RUN_COST_VIEW } from '@quirky/plugin-sdk/resource-views-fixtures'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { deliveryLines } from './src/ui/delivery-summary.js'
import { RunFollower } from './src/ui/run-follower.ts'
import { RunList } from './src/ui/run-list.ts'
import plugin from './src/worker.ts'

const COMMANDS = [
  'history.projects',
  'history.list',
  'history.get',
  'history.changes',
  'panel.list',
  'panel.get',
  'panel.changes',
  'panel.follow',
  'panel.stages',
  'panel.unfollow',
  'provide.captures.resolve',
  'tools.dispatch',
  'history.filter',
  'history.save'
]
const PROJECT = 'project:p1'
const invocation = { kind: 'desktop', subject: 'owner', projectKeys: [PROJECT] }

test('queries quirky.pipelines v1 exports with scoped project grants', async () => {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const sent = []
  const ctx = {
    invocation,
    requests: {
      send: async (req) => {
        sent.push(req)
        return { available: true, result: { ok: true, name: req.name } }
      }
    }
  }
  assert.deepEqual(await invoke('history.list', ctx, { projectKey: 'project:p1', cursor: 'c1' }), {
    ok: true,
    name: 'runs.list'
  })
  assert.deepEqual(
    await invoke('history.get', ctx, { projectKey: 'project:p1', runId: 'r1', cursor: 'next' }),
    { ok: true, name: 'runs.get' }
  )
  assert.deepEqual(await invoke('history.changes', ctx, { projectKey: 'project:p1' }), {
    ok: true,
    name: 'runs.changes'
  })
  await assert.rejects(invoke('history.get', ctx, { projectKey: 'project:p1' }), /Choose a run/)
  await assert.rejects(invoke('history.list', ctx, { projectKey: 'project:other' }), /scope_denied/)
  assert.equal(sent.length, 3)
  assert.equal(sent[0].pluginKey, 'quirky.pipelines')
})

test('restores a saved view only while its project is granted', async () => {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const view = { version: 1, selected: 'r1', scroll: 40, project: 'project:other' }
  const saved = { status: { value: 'running' }, view: { value: view } }
  const shownTo = (projectKeys) =>
    invoke(
      'history.filter',
      {
        invocation: { ...invocation, projectKeys },
        storage: { get: async (key) => saved[key] ?? { value: null } }
      },
      {}
    )
  const status = { value: 'running', live: false }
  assert.deepEqual(await shownTo([PROJECT, 'project:other']), { ...status, view })
  assert.deepEqual(await shownTo([PROJECT]), { ...status, view: null })
})

test('follows runs only once someone turned live updates on', async () => {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const saved = new Map()
  const ctx = {
    invocation,
    storage: {
      get: async (key) => ({ value: saved.get(key) ?? null }),
      set: async (key, value) => saved.set(key, value)
    }
  }
  assert.equal((await invoke('history.filter', ctx, {})).live, false)
  await assert.rejects(invoke('history.save', ctx, { live: 'yes' }), /Invalid live preference/)
  await invoke('history.save', ctx, { live: true })
  assert.equal((await invoke('history.filter', ctx, {})).live, true)
})

test('shows a paired device only its own projects and no host paths', async () => {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const paired = { kind: 'paired-device', subject: 'phone', projectKeys: [PROJECT] }
  const ctx = {
    invocation: paired,
    projects: {
      catalog: async () => ({
        approved: [PROJECT, 'project:other', 'folder:notes'],
        projects: [
          { id: 'p1', displayName: 'Checkout', sourceRepoIds: ['repo'] },
          { id: 'other', displayName: 'Unannounced', sourceRepoIds: [] }
        ],
        folders: [{ id: 'notes', name: 'Private notes', projectGroupId: null }]
      })
    },
    requests: {
      send: async () => ({
        available: true,
        result: {
          stages: [
            {
              stageId: 'build',
              checks: [{ memberKey: 'worktree:repo::/srv/app', diagnostic: 'See /srv/app/run.log' }]
            }
          ],
          cursor: null
        }
      })
    }
  }
  assert.deepEqual(await invoke('history.projects', ctx, {}), {
    approved: [PROJECT],
    projects: [{ id: 'p1', displayName: 'Checkout' }],
    folders: []
  })
  const input = { projectKey: PROJECT, runId: 'r1', stageIds: ['build'] }
  const desktop = { ...ctx, invocation }
  for (const command of ['panel.get', 'panel.stages']) {
    const shown = JSON.stringify(await invoke(command, ctx, input))
    assert.match(shown, /See \[redacted-path\]/)
    assert.ok(!shown.includes('/srv/'))
    assert.ok(JSON.stringify(await invoke(command, desktop, input)).includes('/srv/app/run.log'))
  }
})

/** A delivery summary for a reader that may not see costs, whose checks are out of date. */
const DELIVERY = [
  {
    id: 'summary',
    value: {
      runId: 'r1',
      delivery: 'unknown',
      progress: { done: 2, total: 2 },
      verification: { state: 'stale', verified: 0, required: 1 },
      sources: [
        { id: 'run', state: 'current', revision: 9 },
        { id: 'cost', state: 'withheld', revision: null },
        { id: 'verification', state: 'stale', revision: 8 }
      ]
    }
  },
  {
    id: 'stage.0',
    value: {
      stageId: 'build',
      ordinal: 0,
      name: 'Build',
      attempt: 2,
      verification: { state: 'stale', check: 'tests-pass', checks: [{ digest: 'c0ffee1234' }] }
    }
  }
]

test('names every gap in a delivery and claims no pass for it', () => {
  const lines = deliveryLines(new Map(DELIVERY.map(({ id, value }) => [id, value])))
  assert.deepEqual(lines, [
    'Can’t tell yet whether this was delivered',
    '2 of 2 stages done',
    '0 of 1 required checks passed',
    'Build · tests-pass · passed on older work · attempt 2 · tested c0ffee12',
    'Costs aren’t shared with this panel.',
    'Checks may be out of date.',
    'Read from run 9 · verification 8'
  ])
})

test('gives an agent the followed summary with its gaps, or the reason that there is none', async () => {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const answers = [
    {
      status: 'open',
      frame: {
        ...frame('snapshot', 0, DELIVERY),
        coverage: { state: 'partial', missing: ['cost'] }
      }
    },
    { status: 'unavailable', reason: 'missing' }
  ]
  const opened = []
  const open = async (input) => {
    opened.push(input)
    return answers.shift()
  }
  const call = (input, caller = invocation) => {
    const request = { method: 'call', projectKey: PROJECT, name: 'run_delivery', input }
    return invoke('tools.dispatch', { invocation: caller, liveResources: { open } }, request)
  }
  const { ok, value } = await call({ runId: 'r1' })
  assert.equal(ok, true)
  assert.deepEqual(value.summary, DELIVERY[0].value)
  assert.deepEqual(value.stages, [DELIVERY[1].value])
  assert.deepEqual(value.coverage, { state: 'partial', missing: ['cost'] })
  assert.deepEqual(opened[0], {
    projectKey: PROJECT,
    resource: { provider: 'quirky.pipelines', type: 'run-delivery', key: 'r1' }
  })
  assert.equal((await call({ runId: 'r2' })).code, 'missing')
  assert.equal((await call({})).code, 'invalid_input')
  assert.equal(opened.length, 2)

  const branch = { id: 'summary', value: { runId: 'r3', member: 'worktree:repo::/srv/app' } }
  answers.push({ status: 'open', frame: frame('snapshot', 0, [branch]) })
  const shown = await call({ runId: 'r3' }, { ...invocation, kind: 'paired-device' })
  assert.deepEqual(shown.value.summary, { runId: 'r3', member: 'worktree:repo::[redacted-path]' })
})

test('offers the resource tools and lets no agent widen what they reach', async () => {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const reads = []
  const answers = [
    { status: 'read', records: [] },
    { status: 'unavailable', reason: 'stale_handle' },
    { status: 'unavailable', reason: 'rate_limited', retryAfterMs: 900 }
  ]
  const read = async (input) => {
    reads.push(input)
    return answers.shift()
  }
  const ctx = { invocation, resourceCatalog: { read } }
  const { tools } = await invoke('tools.dispatch', ctx, { method: 'list', projectKey: PROJECT })
  assert.deepEqual(
    tools.map(({ name }) => name),
    [
      'run_delivery',
      'resources_list',
      'resources_describe',
      'resources_read',
      'resource_view_preview',
      'resource_views_list'
    ]
  )
  const call = (input) => {
    const request = { method: 'call', projectKey: PROJECT, name: 'resources_read', input }
    return invoke('tools.dispatch', ctx, request)
  }
  const input = { handle: 'res_1', key: 'r1' }
  assert.deepEqual(await call(input), { ok: true, value: { status: 'read', records: [] } })
  assert.deepEqual(reads, [{ ...input, projectKey: PROJECT }])
  assert.equal((await call(input)).code, 'stale_handle')
  assert.deepEqual((await call(input)).details, { retryAfterMs: 900 })
  for (const extra of [{ projectKey: 'project:other' }, { eligible: [] }]) {
    assert.equal((await call({ ...input, ...extra })).code, 'invalid_input')
  }
  assert.equal(reads.length, 3)
})

test('proposes a view for review and claims nothing was saved', async () => {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const problem = { path: 'sources.0', message: 'is not a resource that this task may use' }
  const answers = [
    { status: 'previewed', viewId: 'view_1', inChat: true, expiresAt: 9 },
    { status: 'refused', problems: [problem] }
  ]
  const asked = []
  const preview = async (input) => {
    asked.push(input)
    return answers.shift()
  }
  const call = (input) => {
    const request = { method: 'call', projectKey: PROJECT, name: 'resource_view_preview', input }
    return invoke('tools.dispatch', { invocation, resourceViews: { preview } }, request)
  }
  const shown = await call({ definition: RUN_COST_VIEW })
  assert.deepEqual(shown.value, {
    status: 'previewed',
    viewId: 'view_1',
    inChat: true,
    expiresAt: 9
  })
  assert.deepEqual(asked, [{ projectKey: PROJECT, definition: RUN_COST_VIEW }])
  const refused = await call({ definition: RUN_COST_VIEW, sample: true })
  assert.equal(refused.ok, false)
  assert.deepEqual(refused.details, { problems: [problem] })
  assert.equal((await call({ definition: {}, projectKey: 'project:other' })).code, 'invalid_input')
  assert.equal(asked.length, 2)
})

test('names a saved view for the plugin that pinned it, and only for that plugin', async () => {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const { pin } = PINNED_VIEW
  const views = [{ viewId: pin.id, revision: 1, title: RUN_COST_VIEW.title, savedAt: 1 }]
  const consumer = { kind: 'plugin', subject: 'quirky.project-resources', projectKeys: [PROJECT] }
  const resolve = (caller, isVerified = true) =>
    invoke(
      'provide.captures.resolve',
      {
        invocation: caller,
        requests: { verify: async () => isVerified },
        resourceViews: { list: async () => ({ status: 'listed', views }) }
      },
      { type: pin.type, id: pin.id }
    )
  const known = { ...consumer, authority: 'a1' }
  assert.deepEqual(await resolve(known), {
    state: 'found',
    title: RUN_COST_VIEW.title,
    revision: pin.revision
  })
  await assert.rejects(resolve(consumer), /scope_denied/)
  await assert.rejects(resolve(known, false), /scope_denied/)
  views.length = 0
  assert.deepEqual(await resolve(known), { state: 'missing' })
})

const summary = (stageId, ordinal, sessions) => ({
  stageId,
  ordinal,
  status: 'open',
  totals: { gates: 0, checks: 0, sessions, decisions: 0 }
})
const frame = (kind, revision, records) => ({
  contract: 1,
  address: {
    version: 1,
    hostId: 'local',
    provider: 'quirky.pipelines',
    projectKey: PROJECT,
    type: 'run',
    keyspace: 1,
    key: 'r1',
    schema: 1
  },
  kind,
  cursor: { schema: 1, epoch: 'e1', revision },
  freshness: { observedAt: 1, staleAt: null },
  coverage: { state: 'complete', missing: [] },
  health: { state: 'healthy', reason: null },
  expiresAt: Date.now() + 300_000,
  ...(kind === 'snapshot'
    ? { reset: null, records }
    : { base: revision - 1, changed: records, removed: [] })
})

/** Follows run r1 through the real worker commands, against the given host. */
async function follow(liveResources) {
  const invoke = await preparePlugin(plugin, COMMANDS)
  const reads = []
  const ctx = {
    invocation,
    liveResources,
    requests: {
      send: async ({ name, input }) => {
        reads.push(name)
        const stages = ['build', 'review'].map((stageId) => ({ stageId, read: reads.length }))
        return { available: true, result: { run: input, stages, cursor: null } }
      }
    }
  }
  const states = []
  const waiting = []
  const follower = new RunFollower(
    { projectKey: PROJECT, runId: 'r1' },
    (command, input) => invoke(command, ctx, input),
    (state) => {
      states.push(state)
      waiting.splice(0).forEach((check) => check())
    }
  )
  follower.start()
  return {
    follower,
    states,
    reads,
    /** Settles once a state matches. */
    async until(matches) {
      while (!matches(states.at(-1))) {
        await new Promise((resolve) => waiting.push(resolve))
      }
      return states.at(-1)
    }
  }
}

test('follows a run, reads only the stages that changed and releases it', async () => {
  const review = () => ({ id: 'stage.1', value: summary('review', 1, 1) })
  const answers = [
    {
      status: 'frame',
      frame: frame('snapshot', 1, [
        { id: 'run', value: { runId: 'r1', status: 'running' } },
        { id: 'stage.0', value: summary('build', 0, 1) },
        review()
      ])
    },
    { status: 'frame', frame: frame('change', 2, [review()]) }
  ]
  const released = []
  const hung = Promise.withResolvers()
  const { follower, states, reads, until } = await follow({
    subscribe: async () => ({ status: 'subscribed', subscription: 's1' }),
    next: async () => answers.shift() ?? hung.promise,
    release: async ({ subscription }) => {
      released.push(subscription)
      hung.resolve({ status: 'ended' })
      return null
    }
  })
  const { phase, run, stages } = await until(({ stages: all }) => all[1]?.detail?.read === 2)
  assert.equal(phase, 'live')
  assert.equal(run.status, 'running')
  assert.deepEqual(
    stages.map(({ detail }) => detail.read),
    [1, 2]
  )

  follower.close()
  const shown = states.length
  await hung.promise
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(released, ['s1'])
  assert.deepEqual(reads, ['runs.get', 'runs.get'])
  assert.equal(states.length, shown)
})

test('asks for the older read when Pipelines has no live runs', async () => {
  const { reads, until } = await follow({
    subscribe: async () => ({ status: 'unavailable', reason: 'not_provided' })
  })
  const { run, reason } = await until(({ phase }) => phase === 'fallback')
  assert.equal(run, null)
  assert.equal(reason, 'not_provided')
  assert.deepEqual(reads, [])
})

/** A provider's list, two runs to a page, whose runs move to its top as they change. */
function changingList(count) {
  let now = 100
  const runs = Array.from({ length: count }, (_, index) => ({
    runId: `r${index}`,
    updatedAt: String(100 - index).padStart(3, '0')
  }))
  const read = async (cursor) => {
    const listed = runs.toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    const start = cursor ? listed.findIndex(({ runId }) => runId === cursor) + 1 : 0
    const page = listed.slice(start, start + 2)
    return {
      runs: page.map((run) => ({ ...run })),
      cursor: start + 2 < listed.length ? page.at(-1).runId : null
    }
  }
  const change = (runId) => {
    runs.find((run) => run.runId === runId).updatedAt = String((now += 1))
  }
  return { read, change }
}
const ids = (list) => list.runs().map(({ runId }) => runId)

test('keeps a run that changed before its page was loaded', async () => {
  const { read, change } = changingList(6)
  const list = new RunList(read)
  await list.readFirst()
  for (const runId of ['r5', 'r4', 'r3']) {
    change(runId)
  }
  await list.readOlder()
  assert.equal(list.hasOlder, false)
  assert.deepEqual(ids(list), ['r0', 'r1', 'r2'])
  await list.catchUp()
  assert.deepEqual(ids(list), ['r3', 'r4', 'r5', 'r0', 'r1', 'r2'])
})

test('loads older runs once when the run it stopped at has moved', async () => {
  const { read, change } = changingList(6)
  const list = new RunList(read)
  await list.readFirst()
  change('r1')
  await list.readOlder()
  await list.catchUp()
  assert.deepEqual(ids(list), ['r1', 'r0', 'r2'])
  assert.equal(list.hasOlder, true)
})

test('looks again when runs change while it catches up', async () => {
  const { read, change } = changingList(7)
  const changes = []
  const list = new RunList(async (cursor) => {
    const page = await read(cursor)
    for (const runId of changes.shift() ?? []) {
      change(runId)
    }
    return page
  })
  await list.readFirst()
  changes.push(['r6', 'r5', 'r4'], ['r3'])
  await list.readOlder()
  await list.catchUp()
  assert.deepEqual(ids(list), ['r3', 'r4', 'r5', 'r6', 'r0', 'r1', 'r2'])
})
