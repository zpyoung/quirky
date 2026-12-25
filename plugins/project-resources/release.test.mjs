import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { preparePlugin } from '@quirky/plugin-sdk/test'

const { path, hash } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))
const commands = [
  ...manifest.contributes.commands.filter(({ openPanel }) => !openPanel).map(({ id }) => id),
  ...manifest.contributes.provides.map(({ handler }) => handler)
]
const scopes = ['project:release-check', 'folder:release-notes']

test('the packed plugin keeps entries and collections per scope across a restart', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'project-resources-release-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  t.after(() => plugin.dispose())
  const context = (projectKey) => ({
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
    projects: {
      catalog: async () => ({
        approved: scopes,
        projects: [{ id: 'release-check', displayName: 'Release', sourceRepoIds: [] }],
        repos: [],
        groups: [],
        folders: [{ id: 'release-notes', name: 'Release', projectGroupId: null }],
        worktrees: [],
        detached: []
      })
    },
    profile: { directory: async () => ({ path: directory, generation: hash }) }
  })
  let invoke = await preparePlugin(plugin, commands)
  let operation = 0
  const call = (command, projectKey, input = {}) =>
    invoke(command, context(projectKey), {
      projectKey,
      ...(/\.(list|read)$/.test(command) ? {} : { operationId: `release-${++operation}` }),
      ...input
    })

  assert.deepEqual(await invoke('slot.open', context(scopes[0]), {}), { panelId: 'resources' })
  const targets = ['https://example.com/plan?tab=2#risks', 'https://github.com/acme/app/issues/3']
  for (const projectKey of scopes) {
    for (const url of targets) {
      const save = () =>
        call('resources.save', projectKey, { target: { kind: 'url', url }, label: 'Plan' })
      const first = await save()
      assert.equal(first.value.status, 'saved')
      assert.deepEqual(await save(), {
        ok: true,
        value: { status: 'exists', entry: first.value.entry }
      })
    }
  }

  const [{ id: resourceId }] = (await call('resources.list', scopes[0])).value.items
  const collections = []
  for (const name of ['Costs', 'Onboarding']) {
    const { collection } = (await call('collections.create', scopes[0], { name })).value
    collections.push(collection.id)
    const added = await call('collections.add', scopes[0], {
      id: collection.id,
      expectedRevision: 1,
      members: [{ resourceId, purpose: `For ${name}` }]
    })
    assert.equal(added.ok, true)
  }

  const search = async (query, projectKey = scopes[0]) =>
    (await invoke('resources.search', context(projectKey), { query })).value
  const [saved] = (await search('for costs')).items
  assert.equal(saved.id, resourceId)
  const costs = saved.uses.find(({ name }) => name === 'Costs')

  const target = { hostId: 'local', id: 'ws_release' }
  const request = (name) => ({
    ...context(scopes[0]),
    invocation: {
      kind: 'plugin',
      subject: 'quirky.workstreams',
      authority: 'release-authority',
      projectKeys: [scopes[0]]
    },
    requests: {
      verify: async (query) =>
        query.name === name &&
        query.consumer === 'quirky.workstreams' &&
        query.authority === 'release-authority'
    }
  })
  const ask = (name, input) => invoke(`provide.${name}`, request(name), { target, ...input })
  const newLink = {
    operationId: 'release-link',
    subject: { kind: 'resource', id: resourceId },
    target: { ...target, name: 'Release Smoke' },
    purpose: 'Rollback plan',
    note: null
  }
  assert.equal((await ask('associations.link', newLink)).value.status, 'linked')
  const inWorkstream = { kind: 'workstream', id: target.id }
  const linkedResults = async () =>
    (
      await invoke('resources.search', context(scopes[0]), {
        query: 'rollback',
        association: inWorkstream
      })
    ).value.items.map(({ id }) => id)
  assert.deepEqual(await linkedResults(), [resourceId])

  const pin = { id: resourceId, expectedRevision: 1, pinned: true }
  assert.equal((await call('resources.pin', scopes[0], pin)).ok, true)
  const written = { expectedRevision: 1, lastOutcome: 'Cutover done', nextStep: 'Watch errors' }
  assert.equal((await call('home.note', scopes[0], written)).ok, true)
  const homeOf = async (projectKey) => {
    const { note, pins } = (await call('home.read', projectKey)).value
    return [note.nextStep, pins.items.map(({ entry }) => entry.id)]
  }

  const beforeRestart = invoke
  plugin.dispose()
  invoke = await preparePlugin(plugin, commands)
  await assert.rejects(
    beforeRestart('resources.list', context(scopes[0]), { projectKey: scopes[0] }),
    /stale_generation/
  )
  assert.deepEqual(await homeOf(scopes[0]), ['Watch errors', [resourceId]])
  assert.deepEqual(await homeOf(scopes[1]), [null, []])
  const sidebar = await invoke('home.sidebar', context(scopes[0]), {})
  assert.deepEqual(sidebar.sidebarItems, [
    { projectKey: scopes[0], resourceId: 'home', title: 'Release', description: 'Watch errors' }
  ])
  for (const projectKey of scopes) {
    const { value } = await call('resources.list', projectKey)
    assert.deepEqual(value.items.map(({ source }) => source.url).sort(), [...targets].sort())
    assert.deepEqual(value.items.map(({ source }) => source.kind).sort(), ['link', 'tracker'])
  }

  for (const [index, name] of ['Costs', 'Onboarding'].entries()) {
    const { items } = (await call('collections.read', scopes[0], { id: collections[index] })).value
    assert.deepEqual(
      items.map(({ membership }) => [membership.resourceId, membership.purpose]),
      [[resourceId, `For ${name}`]]
    )
  }

  assert.deepEqual(await linkedResults(), [resourceId])
  const [link] = (await ask('associations.list', {})).value.items
  assert.deepEqual([link.basis, link.subject.id], ['linked', resourceId])
  const unlink = { operationId: 'release-unlink', id: link.id, expectedRevision: link.revision }
  assert.equal((await ask('associations.unlink', unlink)).ok, true)
  assert.deepEqual(await linkedResults(), [])

  const followed = await search(costs.route)
  assert.deepEqual(
    followed.items.map(({ id, collectionId }) => [id, collectionId]),
    [[resourceId, collections[0]]]
  )
  const nothing = { items: [], total: 0, nextCursor: null }
  assert.deepEqual(await search(costs.route, scopes[1]), nothing)
  const deleted = await call('collections.delete', scopes[0], {
    id: collections[0],
    expectedRevision: 2
  })
  assert.equal(deleted.ok, true)
  assert.deepEqual(await search(costs.route), nothing)
  assert.equal((await search(saved.route)).total, 1)

  const place = (reference) => reference.place
  const asked = []
  const withFiles = {
    ...context(scopes[1]),
    fileReferences: {
      inspect: async ({ references }) => {
        asked.push(...references.map(place))
        return { results: references.map(() => ({ state: 'available', item: 'folder' })) }
      },
      open: async ({ reference }) => {
        asked.push(place(reference))
        return { opened: true, result: { state: 'available', item: 'folder' } }
      }
    }
  }
  const { value: savedFolder } = await invoke('resources.save', withFiles, {
    projectKey: scopes[1],
    operationId: 'release-folder',
    target: { kind: 'project-path', path: 'designs', item: 'folder' }
  })
  const folder = { projectKey: scopes[1], id: savedFolder.entry.id }
  assert.equal((await invoke('resources.open', withFiles, folder)).value.opened, true)
  assert.deepEqual(asked, Array(2).fill({ kind: 'project', path: 'designs' }))
  const removed = await call('resources.unlink', scopes[1], {
    id: savedFolder.entry.id,
    expectedRevision: 1
  })
  assert.equal(removed.ok, true)

  const handle = 'c2VhbGVkLWNoYXQ'
  const shown = []
  const draft = {
    version: 1,
    captureId: '00000000-0000-4000-8000-000000000001',
    projectKey: scopes[1],
    suggestedProjectKey: scopes[1],
    title: 'Why we chose this',
    source: { kind: 'chat' },
    excerpt: { text: 'Only if the user keeps it', shortened: false }
  }
  const withCaptures = {
    ...context(scopes[1]),
    captures: {
      confirm: async () => ({ status: 'ready', draft, handle }),
      open: async ({ source }) => {
        shown.push(source)
        return { result: 'opened' }
      }
    }
  }
  const { value: captured } = await invoke('captures.save', withCaptures, {
    projectKey: scopes[1],
    operationId: 'release-capture',
    captureId: draft.captureId,
    title: draft.title,
    purpose: null,
    visibility: 'people',
    keepText: false,
    addTo: null
  })
  assert.equal(captured.entry.excerpt, null)
  const chat = { projectKey: scopes[1], id: captured.entry.id }
  assert.equal((await invoke('resources.open', withCaptures, chat)).value.opened, true)
  assert.deepEqual(shown, [{ kind: 'handle', handle }])
  const dropped = await call('resources.unlink', scopes[1], { id: chat.id, expectedRevision: 1 })
  assert.equal(dropped.ok, true)

  const locator = { provider: 'quirky.pipelines', type: 'run-delivery', key: 'run_release' }
  const address = { version: 1, hostId: 'local', keyspace: 1, schema: 1, ...locator }
  const run = { ...address, projectKey: scopes[1] }
  const { value: savedRun } = await call('resources.save', scopes[1], {
    target: { kind: 'live', address: run }
  })
  assert.deepEqual(savedRun.entry.source.address, run)
  const turns = []
  const withRuns = {
    ...context(scopes[1]),
    liveResources: {
      subscribe: async (wanted) => {
        turns.push(wanted)
        return { status: 'subscribed', subscription: 'release-subscription' }
      },
      next: async () => ({ status: 'waiting' }),
      release: async (held) => {
        turns.push(held)
        return null
      }
    }
  }
  const following = { projectKey: scopes[1], subscription: 'release-subscription' }
  const wanted = { projectKey: scopes[1], resource: locator }
  const turn = await invoke('live.follow', withRuns, wanted)
  assert.deepEqual(
    [turn.value.status, turn.value.subscription],
    ['waiting', following.subscription]
  )
  assert.equal((await invoke('live.release', withRuns, following)).ok, true)
  assert.deepEqual(turns, [wanted, following])
  const refusedType = { ...wanted, resource: { ...locator, type: 'run-cost' } }
  assert.equal((await invoke('live.follow', withRuns, refusedType)).code, 'invalid_argument')
  const runGone = { id: savedRun.entry.id, expectedRevision: 1 }
  assert.equal((await call('resources.unlink', scopes[1], runGone)).ok, true)

  const launches = []
  const withAgents = {
    ...context(scopes[1]),
    fileReferences: {
      inspect: async ({ references }) => ({
        results: references.map(() => ({ state: 'available', item: 'folder' }))
      })
    },
    sessions: {
      agents: async () => ({
        agents: [
          {
            id: 'claude',
            label: 'Claude',
            isDefault: true,
            starts: [{ surface: 'chat', permissionMode: 'ask' }]
          }
        ]
      }),
      launch: async (request) => {
        launches.push(request)
        throw new Error('The answer was lost')
      },
      receipt: async ({ operationId }) => ({
        state: 'started',
        sessionId: `session of ${operationId}`,
        surface: 'chat',
        agent: 'claude',
        startedAt: '2026-01-01T00:00:00.000Z',
        prompt: 'sent'
      })
    }
  }
  const [reviewed] = (await call('resources.list', scopes[1])).value.items
  const starting = {
    projectKey: scopes[1],
    target: 'task',
    goal: 'Follow the plan',
    workspaceId: scopes[1],
    agent: 'claude',
    resources: [{ id: reviewed.id }]
  }
  const planned = () => invoke('starts.plan', withAgents, starting)
  assert.equal((await planned()).code, 'people_only')
  const share = { id: reviewed.id, expectedRevision: reviewed.revision, visibility: 'agents' }
  assert.equal((await call('resources.share', scopes[1], share)).ok, true)
  const { value: start } = await planned()
  assert.deepEqual([start.state, launches.length], ['draft', 0])
  const pressed = { projectKey: scopes[1], id: start.id }
  const sent = await invoke('starts.confirm', withAgents, { ...pressed, digest: start.digest })
  assert.equal(sent.value.state, 'unknown')
  const settled = (await invoke('starts.check', withAgents, pressed)).value
  assert.deepEqual([settled.state, settled.instructions], ['applied', 'sent'])
  assert.deepEqual(
    launches.map(({ operationId, prompt }) => [operationId, prompt]),
    [[`start:${start.digest}`, start.preview.prompt]]
  )
  const { value: used } = await invoke('resources.backlinks', context(scopes[1]), {
    projectKey: scopes[1],
    id: reviewed.id
  })
  assert.deepEqual(
    used.items.map(({ kind, id }) => [kind, id]),
    [['session', settled.reference]]
  )
  const history = (await call('starts.list', scopes[1])).value.items
  assert.deepEqual(
    history.map(({ id, state, canSend }) => [id, state, canSend]),
    [[start.id, 'applied', false]]
  )
  assert.deepEqual(
    (await call('resources.list', scopes[1])).value.starts.map(({ resourceId: from, id }) => [
      from,
      id
    ]),
    [[reviewed.id, settled.reference]]
  )
  const checked = await invoke('provide.loops.verifyDraft', withAgents, {
    operationId: `start:${start.digest}`
  })
  assert.deepEqual(checked, { ready: false })

  const opened = []
  const withTabs = {
    ...withAgents,
    workspaceTabs: {
      find: async ({ items }) => ({
        neverOpened: false,
        items: items.map(() => ({ state: opened.length > 0 ? 'open' : 'absent' }))
      }),
      open: async ({ item }) => {
        opened.push(item)
        return { status: opened.length > 1 ? 'reused' : 'opened' }
      }
    }
  }
  const step = {
    kind: 'resource',
    id: 'step_00000000-0000-4000-8000-000000000001',
    required: true,
    resourceId: reviewed.id,
    bindingRevision: reviewed.binding.revision
  }
  const { value: savedPreset } = await call('presets.save', scopes[1], {
    name: 'Release review',
    definition: { version: 1, steps: [step] }
  })
  const presetId = savedPreset.preset.id
  for (const status of ['opened', 'reused']) {
    const where = { projectKey: scopes[1], presetId, place: scopes[1] }
    const { value: preview } = await invoke('presets.preview', withTabs, where)
    const { runId, revision, digest } = preview
    const agreed = { ...where, runId, revision, digest }
    const { value: result } = await invoke('presets.open', withTabs, agreed)
    assert.deepEqual([result.isComplete, result.steps.map((one) => one.status)], [true, [status]])
  }
  assert.equal(new Set(opened.map(({ url }) => url)).size, 1)
  const { value: presets } = await call('presets.list', scopes[1])
  assert.deepEqual(
    presets.items.map(({ id, entries }) => [id, entries]),
    [[presetId, 1]]
  )
  assert.deepEqual(
    [presets.places.map(({ place }) => place), presets.unfinished],
    [[scopes[1]], []]
  )
  const { value: kept } = await call('presets.read', scopes[1], { id: presetId })
  assert.deepEqual([kept.preset.definition.steps, kept.unresolved], [[step], []])
  const refusedPreset = await call('presets.save', scopes[1], {
    name: 'With a command',
    definition: { version: 1, steps: [{ ...step, command: 'make release' }] }
  })
  assert.equal(refusedPreset.code, 'invalid_argument')

  const { value: checks } = await call('resources.save', scopes[1], {
    target: { kind: 'snippet', text: 'Run the checks' }
  })
  const source = { id: checks.entry.id, expectedBindingRevision: 1 }
  assert.equal((await call('inputs.freeze', scopes[1], source)).code, 'people_only')
  const shareChecks = { id: source.id, expectedRevision: 1, visibility: 'agents' }
  assert.equal((await call('resources.share', scopes[1], shareChecks)).ok, true)
  const { value: frozen } = await call('inputs.freeze', scopes[1], source)
  assert.deepEqual([frozen.status, frozen.copy.state], ['saved', 'kept'])
  const checksGone = { id: source.id, expectedRevision: 2 }
  assert.equal((await call('resources.unlink', scopes[1], checksGone)).ok, true)
  const copy = { id: frozen.copy.id }
  assert.equal((await call('inputs.read', scopes[1], copy)).value.text, 'Run the checks')
  const { revision, digest } = frozen.copy
  const nightly = { kind: 'loop', placeId: 'loop-release', name: 'Nightly checks' }
  const openCopy = async (projectKey) =>
    (
      await invoke('provide.inputs.open', context(projectKey), {
        ...copy,
        revision,
        digest,
        use: nightly
      })
    ).value
  const handed = await openCopy(scopes[1])
  assert.deepEqual([handed.status, handed.text], ['ok', 'Run the checks'])
  assert.deepEqual(await openCopy(scopes[0]), { status: 'missing' })
  const { value: offered } = await invoke('provide.inputs.list', context(scopes[1]), {})
  assert.deepEqual(
    offered.items.map(({ id, origin }) => [id, origin.kind]),
    [[copy.id, 'snippet']]
  )
  assert.equal((await call('inputs.read', scopes[0], copy)).code, 'not_found')
  assert.equal((await call('inputs.delete', scopes[1], copy)).value.status, 'deleted')
  assert.deepEqual(await openCopy(scopes[1]), { status: 'deleted' })
  const { value: copies } = await call('inputs.list', scopes[1])
  assert.deepEqual(
    copies.items.map(({ id, state, hasResource, usedBy }) => [
      id,
      state,
      hasResource,
      usedBy.loops
    ]),
    [[copy.id, 'deleted', false, 1]]
  )
  assert.equal((await call('inputs.read', scopes[1], copy)).value.text, null)

  const { items, placements } = (await call('resources.list', scopes[0])).value
  const [entry] = items
  const change = { id: entry.id, expectedRevision: entry.revision }
  const edited = await call('resources.rename', scopes[0], { ...change, label: 'Reviewed plan' })
  assert.equal(edited.ok, true)
  const stale = await call('resources.rename', scopes[0], { ...change, label: 'Old draft' })
  assert.equal(stale.code, 'revision_conflict')
  assert.deepEqual(stale.current, edited.value.entry)
  const current = {
    id: entry.id,
    expectedRevision: stale.current.revision,
    confirmedMemberships: placements.map(({ membershipId }) => membershipId)
  }
  assert.equal((await call('resources.unlink', scopes[0], current)).ok, true)
  assert.equal((await call('resources.list', scopes[0])).value.items.length, 1)
  assert.equal((await call('resources.list', scopes[1])).value.items.length, 2)
  await assert.rejects(call('resources.list', 'project:denied'), /scope_denied/)
})
