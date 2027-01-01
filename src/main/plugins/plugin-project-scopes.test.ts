import { ScopedPullRequests, type SubscribeToPullRequests } from './plugin-pull-requests'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { projectCatalog } from '../../shared/plugins/project-catalog'
import { authorizeSource } from './plugin-source-identity'
import { eventProject, readProjectGrants } from './plugin-project-scopes'
import type { InspectRepository } from './plugin-repository-reviews'
import { PluginWorkflows } from './plugin-workflows'

function notebook(grants: string[]) {
  const pluginKey = 'lab.notebook'
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 2,
    publisher: 'lab',
    id: 'notebook',
    name: 'Notebook',
    version: '1.0.0',
    main: 'worker.mjs',
    engines: { quirky: '>=2.0.0' },
    requires: { commands: 1, projects: 1, profile: 1 },
    capabilities: [{ kind: 'projects:read' }, { kind: 'profile:own' }],
    contributes: { commands: [{ id: 'index', title: 'Index notes' }] }
  })
  const result = authorizeSource(
    {
      manifest,
      pluginKey,
      rootDir: '/notebook',
      isDev: false,
      generation: 'generation-one',
      contentHash: null,
      consentFingerprint: ''
    },
    'installed',
    {
      projectId: 'implicit',
      projectGrants: readProjectGrants(JSON.stringify({ [pluginKey]: grants }))
    }
  )
  if ('error' in result) {
    throw new Error(result.error)
  }
  return result
}

it('allows authenticated owner preferences in a private profile without key-value storage', () => {
  const { manifest } = notebook(['project:a'])
  const preferences = {
    ...manifest,
    capabilities: [...manifest.capabilities, { kind: 'panel:invoke' }],
    contributes: {
      ...manifest.contributes,
      panelCommands: [{ id: 'index', access: 'preferences' }]
    }
  }
  expect(pluginManifestSchema.safeParse(preferences).success).toBe(false)
  const owner = { ...preferences, requires: { ...preferences.requires, invocation: 1 } }
  expect(pluginManifestSchema.safeParse(owner).success).toBe(true)
  expect(
    pluginManifestSchema.safeParse({
      ...owner,
      capabilities: owner.capabilities.filter((c) => c.kind !== 'profile:own')
    }).success
  ).toBe(false)
})

it('requires explicit host grants and binds consent to the canonical set', () => {
  expect(() => notebook([])).toThrow(/explicit project grants/)
  expect(() => notebook(['*'])).toThrow(/explicit project grants/)
  const a = notebook(['folder:a', 'project:b'])
  expect(notebook(['project:b', 'folder:a', 'folder:a']).consentFingerprint).toBe(
    a.consentFingerprint
  )
  expect(notebook(['project:b']).consentFingerprint).not.toBe(a.consentFingerprint)
})

it('projects the approved catalog, including siblings and ancestors, and fences a pending call', async () => {
  const plugin = notebook(['project:a', 'folder:f', 'project:detached'])
  let enabled = true
  const catalog = {
    projects: [
      { id: 'a', displayName: 'A', sourceRepoIds: ['r'] },
      { id: 'b', displayName: 'B', sourceRepoIds: ['s'] }
    ],
    repos: [
      { id: 'r', projectGroupId: 'g' },
      { id: 's', projectGroupId: 'hidden' }
    ],
    groups: [
      { id: 'g', name: 'Project', parentGroupId: 'parent' },
      { id: 'parent', name: 'Company', parentGroupId: null },
      { id: 'hidden', name: 'Private', parentGroupId: null }
    ],
    folders: [
      { id: 'f', name: 'Notes', projectGroupId: 'g', folderPath: '/private' },
      { id: 'private', name: 'Private', projectGroupId: 'hidden' }
    ],
    worktrees: [
      { id: 'first', repoId: 'r', projectId: 'a' },
      { id: 'second', repoId: 'r', projectId: null },
      { id: 'other', repoId: 's', projectId: 'b' }
    ]
  }
  const runtime = new PluginWorkflows(
    '/profile',
    undefined,
    async () => undefined,
    () => enabled,
    async () => {},
    async () => catalog
  )
  try {
    runtime.reconcile([plugin])
    const call = runtime.bind(plugin)
    const visible = projectCatalog.parse(await call('projects.catalog', {}))
    expect(visible.projects.map((p) => p.id)).toEqual(['a'])
    expect(visible.groups.map((g) => g.id)).toEqual(['g', 'parent'])
    expect(visible.folders).toEqual([{ id: 'f', name: 'Notes', projectGroupId: 'g' }])
    expect(visible.worktrees.map((w) => w.id)).toEqual(['first', 'second'])
    expect(visible.detached).toEqual(['project:detached'])
    expect(await call('profile.directory', {})).toEqual({
      path: '/profile/plugin-data/lab.notebook',
      generation: 'generation-one'
    })
    const pending = call('projects.catalog', {})
    enabled = false
    await expect(pending).rejects.toThrow('stale_generation')
    await expect(call('profile.directory', {})).rejects.toThrow('stale_generation')
    enabled = true
    runtime.reconcile([{ ...plugin, generation: 'two' }])
    await expect(call('projects.catalog', {})).rejects.toThrow('stale_generation')
  } finally {
    runtime.close()
  }
})

it('limits private versioned notebook requests to the intersection and rechecks both grants', async () => {
  const notebookPlugin = notebook(['folder:f', 'project:a'])
  const request = { pluginKey: 'lab.index', name: 'record', version: 1 }
  const envelope = {
    ...request,
    input: { subject: 'forged', title: 'Draft' },
    projectKey: 'folder:f'
  }
  const base = notebookPlugin.manifest
  const requires = { ...base.requires, requests: 1, invocation: 1, availability: 1 }
  const caller = {
    ...notebookPlugin,
    manifest: pluginManifestSchema.parse({
      ...base,
      requires,
      capabilities: [...base.capabilities, { kind: 'requests:send' }],
      contributes: { ...base.contributes, requests: [request] }
    })
  }
  const route = { name: 'record', version: 1, handler: 'recordNote', consumers: [caller.pluginKey] }
  const provider = {
    ...notebookPlugin,
    pluginKey: request.pluginKey,
    projectScopes: ['folder:f', 'project:b'],
    projectId: 'different-grants',
    manifest: pluginManifestSchema.parse({
      ...base,
      id: 'index',
      requires,
      contributes: { provides: [route] }
    })
  }
  expect(
    pluginManifestSchema.safeParse({
      ...provider.manifest,
      contributes: { provides: [route], commands: [{ id: route.handler, title: 'forbidden' }] }
    }).success
  ).toBe(false)
  let revoked = ''
  let proof: string | undefined
  const invokeCommand = vi.fn(
    async (_id: string, _input?: unknown, invocation?: { authority?: string }) => {
      proof = invocation?.authority
      return { uid: 'note-3' }
    }
  )
  const host = new PluginWorkflows(
    '/profile',
    undefined,
    async () => undefined,
    (p) => p.pluginKey !== revoked,
    async () => {},
    undefined,
    async () => ({
      commands: [route.handler],
      invokeCommand,
      deliverEvent: vi.fn(),
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: vi.fn(),
      onExit: vi.fn()
    })
  )
  try {
    const available = (projectKey = 'folder:f') =>
      host.bind(caller)('availability.check', { ...request, projectKey })
    const send = (params: unknown) => host.bind(caller)('requests.send', params)
    host.reconcile([caller])
    await expect(available()).resolves.toEqual({ available: false, reason: 'not_enabled' })
    await expect(send(envelope)).resolves.toEqual({ available: false, reason: 'not_enabled' })
    host.reconcile([
      caller,
      {
        ...provider,
        manifest: pluginManifestSchema.parse({
          ...provider.manifest,
          contributes: { provides: [{ ...route, version: 2 }] }
        })
      }
    ])
    await expect(available()).resolves.toEqual({ available: false, reason: 'incompatible' })
    await expect(send(envelope)).resolves.toEqual({ available: false, reason: 'incompatible' })
    host.reconcile([caller, provider])
    await expect(available()).resolves.toEqual({ available: true })
    for (const projectKey of ['project:a', 'project:b']) {
      await expect(available(projectKey)).rejects.toThrow('scope_denied')
      await expect(send({ ...envelope, projectKey })).rejects.toThrow('scope_denied')
    }
    await expect(send({ ...envelope, name: 'other' })).rejects.toThrow('scope_denied')
    await expect(send({ ...envelope, input: { text: 'x'.repeat(65536) } })).rejects.toThrow(
      'payload_too_large'
    )
    expect(invokeCommand).not.toHaveBeenCalled()
    await expect(send(envelope)).resolves.toEqual({ available: true, result: { uid: 'note-3' } })
    expect(invokeCommand).toHaveBeenCalledWith('recordNote', envelope.input, {
      kind: 'plugin',
      authority: expect.any(String),
      subject: 'lab.notebook',
      projectKeys: ['folder:f']
    })
    const verify = () =>
      host.bind(provider)('requests.verify', {
        consumer: caller.pluginKey,
        name: request.name,
        version: 1,
        projectKey: 'folder:f',
        authority: proof
      })
    await expect(verify()).resolves.toBe(true)
    const pending = send(envelope)
    revoked = caller.pluginKey
    await expect(pending).rejects.toThrow('stale_generation')
    await expect(verify()).resolves.toBe(false)
    expect(invokeCommand).toHaveBeenCalledTimes(1)
  } finally {
    host.close()
  }
})

it('requires an explicit approved workspace for project-aware session actions', () => {
  const plugin = notebook(['folder:a', 'project:b'])
  for (const method of ['agents.completed', 'agents.start', 'agents.inspect', 'agents.message']) {
    for (const key of [undefined, plugin.projectId, 'folder:b', 'project:a']) {
      expect(() => eventProject(plugin, method, key)).toThrow('scope_denied')
    }
    expect(eventProject(plugin, method, 'folder:a')).toBe('folder:a')
    expect(eventProject(plugin, method, 'project:b')).toBe('project:b')
  }
  expect(eventProject(plugin, 'records.get', 'folder:a')).toBe(plugin.projectId)
})

it('delivers bounded review metadata to one approved notebook and drops a revoked observation', async () => {
  const original = notebook(['project:a'])
  const subscription = {
    ...original.manifest,
    requires: { ...original.manifest.requires, pullRequests: 1 },
    contributes: { events: [{ on: 'pullRequest.observed' }] },
    capabilities: [...original.manifest.capabilities, { kind: 'events:subscribe' }]
  }
  expect(pluginManifestSchema.safeParse(subscription).success).toBe(false)
  const manifest = pluginManifestSchema.parse({
    ...subscription,
    capabilities: [...subscription.capabilities, { kind: 'pullRequests:read' }]
  })
  const plugin = { ...original, manifest }
  const deliverEvent = vi.fn()
  const stop = vi.fn()
  let receive!: Parameters<SubscribeToPullRequests>[0]
  const subscribe = vi.fn((handle: typeof receive) => {
    receive = handle
    return stop
  })
  const catalog = {
    projects: [
      { id: 'a', displayName: 'A', sourceRepoIds: ['repo'] },
      { id: 'b', displayName: 'B', sourceRepoIds: ['other'] }
    ],
    worktrees: [
      { id: 'one', repoId: 'repo', projectId: null },
      { id: 'two', repoId: 'other', projectId: 'b' }
    ],
    repos: [],
    groups: [],
    folders: []
  }
  const reviews = new ScopedPullRequests(
    subscribe,
    async () => catalog,
    () => true,
    async () => ({
      commands: [],
      invokeCommand: vi.fn(),
      deliverEvent,
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: vi.fn(),
      onExit: vi.fn()
    })
  )
  reviews.reconcile([original])
  expect(subscribe).not.toHaveBeenCalled()
  reviews.reconcile([plugin])
  reviews.reconcile([plugin])
  expect(subscribe).toHaveBeenCalledOnce()
  const pr = {
    number: 11,
    title: 'Notes',
    state: 'open',
    checksStatus: 'pending',
    url: 'https://example.org/repo/pull/11'
  }
  const body = vi.fn(async () => 'content')
  const event = {
    pr: { ...pr, private: 'secret' },
    worktreeId: 'one',
    repoId: 'repo',
    fetchBody: body
  }
  receive({ ...event, worktreeId: 'two', repoId: 'other' })
  receive(event)
  await vi.waitFor(() => expect(deliverEvent).toHaveBeenCalledOnce())
  expect(body).toHaveBeenCalledOnce()
  expect(deliverEvent).toHaveBeenCalledWith('pullRequest.observed', {
    pr,
    body: 'content',
    projectKey: 'project:a',
    worktreeId: 'one'
  })
  receive({
    ...event,
    fetchBody: async () => {
      reviews.reconcile([])
      return 'revoked'
    }
  })
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
  expect(deliverEvent).toHaveBeenCalledOnce()
})

it('lets a notebook read branch facts only while the repository remains in the approved project', async () => {
  const base = notebook(['project:a'])
  const notebookPlugin = {
    ...base,
    manifest: pluginManifestSchema.parse({
      ...base.manifest,
      requires: { ...base.manifest.requires, pullRequests: 1, repositoryReviews: 1, invocation: 1 },
      capabilities: [...base.manifest.capabilities, { kind: 'pullRequests:read' }]
    })
  }
  const sourceRepoIds = ['r']
  const catalog = async () => ({
    projects: [{ id: 'a', displayName: 'Notebook', sourceRepoIds }],
    repos: [
      { id: 'r', projectGroupId: null },
      { id: 's', projectGroupId: null }
    ],
    groups: [],
    folders: [],
    worktrees: []
  })
  const inspect = vi.fn<InspectRepository>(async () => ({ state: 'head', head: 'a'.repeat(40) }))
  const runtime = new PluginWorkflows(
    '/profile',
    undefined,
    async () => undefined,
    () => true,
    async () => {},
    catalog,
    undefined,
    undefined,
    inspect
  )
  try {
    runtime.reconcile([notebookPlugin])
    const call = runtime.bind(notebookPlugin)
    const query = { projectKey: 'project:a', repoId: 'r', kind: 'head', branch: 'team/notes' }
    const read = (change: Record<string, unknown>) =>
      call('repositoryReviews.inspect', { ...query, ...change })
    for (const branch of ['--help', 'main~1', 'refs/../main', 'topic:secret', 'a..b', 'main@{0}']) {
      await expect(read({ branch })).rejects.toThrow()
    }
    await expect(read({ projectKey: 'project:b' })).rejects.toThrow('scope_denied')
    await expect(read({ repoId: 's' })).rejects.toThrow('scope_denied')
    expect(inspect).not.toHaveBeenCalled()
    expect(await read({})).toEqual({ state: 'head', head: 'a'.repeat(40) })
    inspect.mockResolvedValueOnce({ state: 'base', baseRef: 'origin/main' })
    const defaultBase = { projectKey: 'project:a', repoId: 'r', kind: 'default-base' }
    expect(await call('repositoryReviews.inspect', defaultBase)).toEqual({
      state: 'base',
      baseRef: 'origin/main'
    })
    inspect.mockImplementationOnce(async () => {
      sourceRepoIds.length = 0
      return { state: 'head', head: 'b'.repeat(40) }
    })
    await expect(read({})).rejects.toThrow('scope_denied')
  } finally {
    runtime.close()
  }
})

describe('worktree branches in the catalog', () => {
  const shipped = readFileSync(
    new URL('../../../plugins/project-resources/quirky-plugin.json', import.meta.url),
    'utf8'
  )
  const plain = {
    manifestVersion: 1,
    pluginApi: 2,
    publisher: 'lab',
    id: 'notebook',
    name: 'Notebook',
    version: '1.0.0',
    main: 'worker.mjs',
    engines: { quirky: '>=2.0.0' },
    requires: { commands: 1, projects: 1, invocation: 1, requests: 1 },
    capabilities: [{ kind: 'projects:read' }]
  }
  const providing = (route: object) => ({
    ...plain,
    contributes: {
      provides: [
        {
          name: 'agentManifest',
          version: 1,
          handler: 'manifest',
          consumers: ['quirky.host'],
          ...route
        }
      ]
    }
  })

  function install(input: unknown) {
    const manifest = pluginManifestSchema.parse(input)
    const pluginKey = `${manifest.publisher}.${manifest.id}`
    const plugin = authorizeSource(
      {
        manifest,
        pluginKey,
        rootDir: '/plugin',
        isDev: false,
        generation: 'one',
        contentHash: null,
        consentFingerprint: ''
      },
      'installed',
      { projectGrants: { [pluginKey]: ['project:app'] } }
    )
    if ('error' in plugin) {
      throw new Error(plugin.error)
    }
    return plugin
  }

  async function worktreesSeenBy(plugin: ReturnType<typeof install>) {
    const runtime = new PluginWorkflows(
      '/profile',
      undefined,
      async () => undefined,
      () => true,
      async () => {},
      async () => ({
        projects: [{ id: 'app', displayName: 'App', sourceRepoIds: ['repo'] }],
        repos: [{ id: 'repo', projectGroupId: null }],
        folders: [],
        groups: [],
        worktrees: [
          { id: 'ship', repoId: 'repo', projectId: 'app', branch: 'refs/heads/feature/ship' },
          { id: 'detached', repoId: 'repo', projectId: 'app', branch: null }
        ]
      })
    )
    try {
      runtime.reconcile([plugin])
      return projectCatalog.parse(await runtime.bind(plugin)('projects.catalog', {})).worktrees
    } finally {
      runtime.close()
    }
  }

  const withoutBranches = [
    { id: 'ship', repoId: 'repo', projectId: 'app' },
    { id: 'detached', repoId: 'repo', projectId: 'app' }
  ]
  const withBranches = [{ ...withoutBranches[0], branch: 'feature/ship' }, withoutBranches[1]]

  it.each([
    ['a plugin that answers the agent manifest for the host', providing({})],
    ['Project Resources as shipped', JSON.parse(shipped.replace('__FIRST_V2_HOST__', '2.0.0'))]
  ])('names them for %s', async (_, manifest) => {
    expect(await worktreesSeenBy(install(manifest))).toEqual(withBranches)
  })

  it.each([
    ['declares nothing', plain],
    [
      'only has the key of Project Resources',
      { ...plain, publisher: 'quirky', id: 'project-resources' }
    ],
    ['answers another version', providing({ version: 2 })],
    ['answers only other plugins', providing({ consumers: ['lab.index'] })]
  ])('leaves them out for a plugin that %s', async (_, manifest) => {
    expect(await worktreesSeenBy(install(manifest))).toEqual(withoutBranches)
  })

  it('asks the owner again when an update declares it', () => {
    expect(install(providing({})).consentFingerprint).not.toBe(install(plain).consentFingerprint)
  })
})
