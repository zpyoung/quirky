import { botPluginActions, installBotActionHost } from './plugin-bot-actions'
import { authorizeSource } from './plugin-source-identity'
import { buildPluginWorkerSpawnSpec } from './plugin-worker-spawn-spec'
import { PluginConsultRegistry } from './plugin-consult-registry'
import { listAvatarActions, runAvatarAction } from './plugin-avatar-actions'
import { PluginCommandRegistry } from './plugin-command-registry'
import { afterEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { toolCatalog, toolRequest } from '../../shared/plugins/plugin-tools'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { approvedCatalog } from './plugin-project-scopes'
import {
  assertPluginWorkerCommand,
  invokePluginCommand,
  scopedPanelCaller,
  scopedToolCaller
} from './plugin-command-invocation'

const notebook = {
  manifestVersion: 1,
  pluginApi: 2,
  publisher: 'lab',
  id: 'notebook',
  name: 'Notebook',
  version: '1.0.0',
  engines: { quirky: '>=2.0.0' },
  main: 'worker.mjs',
  requires: { commands: 1, projects: 1, invocation: 1, tools: 1 },
  capabilities: [{ kind: 'projects:read' }],
  contributes: {
    commands: [
      { id: 'catalog', title: 'Tools' },
      { id: 'purge', title: 'Purge' }
    ],
    tools: 'catalog'
  }
}
const plugin = {
  manifest: pluginManifestSchema.parse(notebook),
  pluginKey: 'lab.notebook',
  rootDir: '/notebook',
  isDev: false,
  contentHash: null,
  consentFingerprint: '',
  projectScopes: ['project:a', 'folder:b']
}
const device = { kind: 'paired-device' as const, subject: 'phone' }
const request = {
  method: 'call',
  projectKey: 'folder:b',
  name: 'append',
  input: { text: 'new line' }
}
afterEach(() => {
  vi.unstubAllEnvs()
})

it('only invokes the declared tool entry with the intersection of project and device grants', () => {
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { 'lab.notebook': ['folder:b', 'project:c'] } })
  )
  const call = (params: unknown) => scopedToolCaller(plugin, 'catalog', params, device)
  expect(call(request)).toEqual({ ...device, projectKeys: ['folder:b'] })
  expect(() => call({ ...request, projectKey: 'project:a' })).toThrow('scope_denied')
  expect(() => call({ ...request, projectKey: 'project:c' })).toThrow('scope_denied')
  expect(() => call({ ...request, subject: 'owner' })).toThrow()
  expect(() => scopedToolCaller(plugin, 'purge', request, device)).toThrow('scope_denied')
  vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
  expect(() => call(request)).toThrow('scope_denied')
})

it('requires an authenticated CLI and refuses direct calls to private worker actions', () => {
  const cli = { kind: 'local-cli' as const, subject: 'local' }
  expect(scopedToolCaller(plugin, 'catalog', request, cli)?.projectKeys).toEqual(['folder:b'])
  expect(() => scopedToolCaller(plugin, 'purge', request, cli)).toThrow('scope_denied')
  expect(() => scopedToolCaller(plugin, 'catalog', request)).toThrow('scope_denied')
  expect(() =>
    scopedToolCaller(plugin, 'catalog', request, { kind: 'avatar', subject: 'agent' })
  ).toThrow('scope_denied')
})

it('rejects undeclared, ambiguous and unversioned tool routes', () => {
  expect(
    pluginManifestSchema.safeParse({
      ...notebook,
      requires: { ...notebook.requires, tools: undefined }
    }).success
  ).toBe(false)
  expect(
    pluginManifestSchema.safeParse({
      ...notebook,
      contributes: { ...notebook.contributes, tools: 'missing' }
    }).success
  ).toBe(false)
  const tool = {
    name: 'append',
    description: 'Append note',
    inputSchema: { type: 'object', properties: {} }
  }
  expect(
    toolCatalog.safeParse({
      skill: { name: 'notes', instructions: 'Write notes.' },
      tools: [tool, tool]
    }).success
  ).toBe(false)
})

it('limits panel selectors and actions to the current caller and hides private commands', async () => {
  const declaration = {
    ...notebook,
    requires: { ...notebook.requires, 'panels.project': 1 },
    capabilities: [...notebook.capabilities, { kind: 'panel:invoke' }],
    contributes: {
      ...notebook.contributes,
      commands: [
        ...notebook.contributes.commands,
        { id: 'choose', title: 'Choose notebook', internal: true },
        { id: 'edit', title: 'Add a line', internal: true }
      ],
      panelCommands: [
        { id: 'choose', access: 'projects' },
        { id: 'edit', access: 'project' }
      ]
    }
  }
  const panel = { ...plugin, manifest: pluginManifestSchema.parse(declaration) }
  const registry = new PluginCommandRegistry()
  registry.reconcile([panel], () => true)
  expect(registry.list().map((c) => c.id)).toEqual(['purge'])
  expect(
    pluginManifestSchema.safeParse({ ...declaration, requires: notebook.requires }).success
  ).toBe(false)
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { 'lab.notebook': ['folder:b', 'project:c'] } })
  )
  expect(scopedPanelCaller(panel, 'choose', {}, device)?.projectKeys).toEqual(['folder:b'])
  expect(() => scopedPanelCaller(panel, 'choose', { projectKey: 'project:a' }, device)).toThrow()
  const write = { projectKey: 'folder:b', text: 'note' }
  const phone = { ...device, clientKind: 'mobile' as const }
  const optedIn = {
    ...panel,
    manifest: pluginManifestSchema.parse({
      ...declaration,
      requires: { ...declaration.requires, 'panels.mobile': 1 }
    })
  }
  expect(scopedPanelCaller(panel, 'edit', write, phone)).not.toHaveProperty('clientKind')
  expect(
    scopedPanelCaller(optedIn, 'edit', { ...write, clientKind: 'mobile' }, device)
  ).not.toHaveProperty('clientKind')
  expect(scopedPanelCaller(optedIn, 'edit', write, phone)).toEqual({
    ...phone,
    projectKeys: ['folder:b']
  })
  expect(scopedPanelCaller(optedIn, 'choose', {}, phone)).toEqual({
    ...phone,
    projectKeys: ['folder:b']
  })
  expect(scopedPanelCaller(panel, 'edit', write, device)).toEqual({
    ...device,
    projectKeys: ['folder:b']
  })
  expect(() =>
    scopedPanelCaller(panel, 'edit', { ...write, projectKey: 'project:a' }, device)
  ).toThrow('scope_denied')
  expect(() => scopedPanelCaller(panel, 'edit', write)).toThrow('scope_denied')
  expect(() =>
    scopedPanelCaller(panel, 'edit', write, { kind: 'local-cli', subject: 'agent' })
  ).toThrow('scope_denied')
  const invokeCommand = vi.fn()
  const activating = invokePluginCommand(
    {
      ensure: async () => ({
        commands: ['edit'],
        invokeCommand,
        deliverEvent: vi.fn(),
        lastActivityAt: () => 0,
        inFlightCount: () => 0,
        dispose: async () => {},
        kill: vi.fn(),
        onExit: vi.fn()
      })
    },
    () => optedIn,
    optedIn.pluginKey,
    'edit',
    write,
    phone
  )
  vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
  await expect(activating).rejects.toThrow('scope_denied')
  expect(invokeCommand).not.toHaveBeenCalled()
  expect(() => scopedPanelCaller(panel, 'edit', write, device)).toThrow('scope_denied')
  expect(
    scopedPanelCaller(panel, 'choose', {}, { kind: 'desktop', subject: 'owner' })?.projectKeys
  ).toEqual(plugin.projectScopes)
})

it('binds a tool call to a verified live session in its approved project', async () => {
  const declaration = {
    ...notebook,
    requires: { ...notebook.requires, toolSource: 1 },
    capabilities: [...notebook.capabilities, { kind: 'toolSource:read' }]
  }
  expect(
    pluginManifestSchema.safeParse({ ...declaration, capabilities: notebook.capabilities }).success
  ).toBe(false)
  expect(
    pluginManifestSchema.safeParse({ ...declaration, requires: notebook.requires }).success
  ).toBe(false)
  const active = { ...plugin, generation: 'one', manifest: pluginManifestSchema.parse(declaration) }
  const cli = { kind: 'local-cli' as const, subject: 'cli' }
  const agent = {
    agent: 'codex',
    terminalHandle: 'private-terminal',
    worktreeId: 'repo::/sibling',
    processIncarnation: 'private-process'
  }
  const identities = {
    projects: [{ id: 'a', displayName: 'Notes', sourceRepoIds: ['repo'] }],
    repos: [{ id: 'repo', projectGroupId: null }],
    groups: [],
    folders: [{ id: 'b', name: 'Archive', projectGroupId: null }],
    worktrees: [
      {
        id: agent.worktreeId,
        projectId: 'a',
        repoId: 'repo',
        branch: 'editor',
        head: 'a'.repeat(40)
      }
    ]
  }
  expect(approvedCatalog(identities, ['project:a']).worktrees).toEqual([
    { id: agent.worktreeId, projectId: 'a', repoId: 'repo' }
  ])
  let enabled = true
  const invokeCommand = vi.fn(async (_id: string, _input: unknown, _caller?: PluginInvocation) => ({
    ok: true,
    value: null
  }))
  const controller = {
    ensure: async () => ({
      commands: ['catalog'],
      invokeCommand,
      deliverEvent: vi.fn(),
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: vi.fn(),
      onExit: vi.fn()
    })
  }
  let session: typeof agent | null = agent
  const verifyAgent = vi.fn(() => session)
  const call = (projectKey: string, during = () => {}) =>
    invokePluginCommand(
      controller,
      () => (enabled ? active : null),
      active.pluginKey,
      'catalog',
      { ...request, projectKey },
      cli,
      {
        verifyAgent,
        catalog: async () => {
          during()
          return identities
        }
      }
    )
  await call('project:a')
  const source = invokeCommand.mock.calls[0]?.[2]?.source
  expect(source).toEqual({
    agent: 'codex',
    workspace: 'worktree:repo::/sibling',
    session: expect.stringMatching(/^[0-9a-f]{64}$/),
    branch: 'editor',
    commit: 'a'.repeat(40)
  })
  await expect(call('folder:b')).rejects.toThrow('scope_denied')
  await expect(
    call('project:a', () => {
      session = { ...agent, processIncarnation: 'replaced' }
    })
  ).rejects.toThrow('scope_denied')
  expect(invokeCommand).toHaveBeenCalledTimes(1)
  session = { ...agent, worktreeId: 'folder:b' }
  await call('folder:b')
  const folder = invokeCommand.mock.calls[1]?.[2]?.source
  expect(folder).toEqual({ agent: 'codex', workspace: 'folder:b', session: expect.any(String) })
  expect(folder?.session).not.toEqual(source?.session)
  session = null
  await call('project:a')
  expect(invokeCommand.mock.calls[2]?.[2]?.source).toBeUndefined()
  session = agent
  await expect(
    call('project:a', () => {
      enabled = false
    })
  ).rejects.toThrow('scope_denied')
  expect(invokeCommand).toHaveBeenCalledTimes(3)
})

it('shares only declared Avatar actions, scoped to the selected project and the reviewed generation', async () => {
  const declaration = {
    ...notebook,
    requires: { ...notebook.requires, avatarActions: 1 },
    contributes: { ...notebook.contributes, avatarActions: ['append'] }
  }
  expect(
    pluginManifestSchema.safeParse({ ...declaration, requires: notebook.requires }).success
  ).toBe(false)
  const generation = '84966870-f316-4cc3-8cc1-38dfb17c8246'
  const current = { ...plugin, generation, manifest: pluginManifestSchema.parse(declaration) }
  const invoke = vi.fn(async (_id: string, args: unknown, _caller?: PluginInvocation) =>
    toolRequest.parse(args).method === 'list'
      ? {
          skill: { name: 'notes', instructions: 'Edit a note.' },
          tools: ['append', 'erase'].map((name) => ({
            name,
            description: name,
            inputSchema: { type: 'object', properties: {} }
          }))
        }
      : { ok: true, value: 'added' }
  )
  let revoked = false
  let reloaded = false
  let enabled = true
  const controller = {
    ensure: async () => {
      if (reloaded) {
        current.generation = 'new-worker'
      }
      if (revoked) {
        current.projectScopes = ['project:a']
      }
      return {
        commands: ['catalog'],
        invokeCommand: invoke,
        deliverEvent: vi.fn(),
        lastActivityAt: () => 0,
        inFlightCount: () => 0,
        dispose: async () => {},
        kill: vi.fn(),
        onExit: vi.fn()
      }
    }
  }
  const host: Parameters<typeof listAvatarActions>[0] = {
    options: { projectId: 'folder:b' },
    whenReady: async () => {},
    getDiscovered: () => [current],
    findValidPlugin: (key) => (key === plugin.pluginKey ? current : null),
    activationState: () => (enabled ? 'approved' : 'disabled'),
    invokeCommand: (key, id, input, caller) =>
      invokePluginCommand(controller, () => (enabled ? current : null), key, id, input, caller)
  }
  const params = {
    pluginKey: plugin.pluginKey,
    projectKey: request.projectKey,
    generation,
    name: request.name,
    version: 1 as const,
    input: request.input
  }
  const actions = await listAvatarActions(host, 'private-session')
  expect(actions.map((action) => action.name)).toEqual(['append'])
  expect(actions[0]).toMatchObject({ generation, projectKey: 'folder:b', version: 1 })
  await expect(runAvatarAction(host, 'private-session', params)).resolves.toEqual({
    ok: true,
    value: 'added'
  })
  expect(invoke.mock.calls[1][2]).toEqual({
    kind: 'avatar',
    subject: expect.stringMatching(/^[a-f0-9]{64}$/),
    projectKeys: ['folder:b']
  })
  for (const change of [{ name: 'erase' }, { projectKey: 'project:a' }]) {
    await expect(
      runAvatarAction(host, 'private-session', { ...params, ...change })
    ).rejects.toThrow('scope_denied')
  }
  await expect(
    runAvatarAction(host, 'private-session', { ...params, generation: 'old' })
  ).rejects.toThrow(
    'stale_generation: No action ran. Call plugins.listActions again on this same host'
  )
  enabled = false
  expect(await listAvatarActions(host, 'private-session')).toEqual([])
  await expect(runAvatarAction(host, 'private-session', params)).rejects.toThrow('scope_denied')
  enabled = true
  revoked = true
  await expect(runAvatarAction(host, 'private-session', params)).rejects.toThrow('scope_denied')
  revoked = false
  current.projectScopes = ['folder:b']
  reloaded = true
  await expect(runAvatarAction(host, 'private-session', params)).rejects.toThrow('scope_denied')
  expect(invoke).toHaveBeenCalledTimes(2)
})

it('only discloses reviewed Consult fields to the selected notebook generation and project', async () => {
  const contribution = { command: 'save', title: 'Save note' }
  const declaration = {
    ...notebook,
    requires: { ...notebook.requires, consultExports: 1 },
    contributes: {
      ...notebook.contributes,
      consultExports: contribution,
      commands: [...notebook.contributes.commands, { id: 'save', internal: true, title: 'Save' }]
    }
  }
  expect(
    pluginManifestSchema.safeParse({
      ...declaration,
      contributes: {
        ...declaration.contributes,
        consultExports: { ...contribution, command: 'catalog' }
      }
    }).success
  ).toBe(false)
  const current = {
    ...plugin,
    generation: 'generation-one',
    manifest: pluginManifestSchema.parse(declaration)
  }
  expect(() => assertPluginWorkerCommand(current, 'save')).toThrow('scope_denied')
  const catalog = {
    projects: [{ id: 'a', displayName: 'Work', sourceRepoIds: ['repo'] }],
    repos: [{ id: 'repo', projectGroupId: null }],
    groups: [],
    folders: [{ id: 'b', name: 'Archive', projectGroupId: null }],
    worktrees: [{ id: 'tree', repoId: 'repo', projectId: null }]
  }
  const invokeCommand = vi.fn(async (_id: string, _args?: unknown, _caller?: PluginInvocation) => ({
    reference: 'note-1'
  }))
  let reload = false
  const registry = new PluginConsultRegistry(
    () => [current],
    async () => {
      if (reload) {
        current.generation = 'generation-two'
      }
      return { invokeCommand }
    },
    async () => catalog
  )
  const desktop = { kind: 'desktop' as const, subject: 'owner' }
  const fields = { title: 'Note', summary: 'Private', context: 'Review', openPoints: 'Scope' }
  const session = 'private-session'
  const debate = 'private-debate'
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { [plugin.pluginKey]: ['folder:b'] } })
  )
  expect(await registry.list(device, 'worktree:tree')).toEqual([])
  expect(await registry.list(desktop, 'tree')).toMatchObject([{ projectKey: 'project:a' }])
  catalog.projects.push({ id: 'second', displayName: 'Other', sourceRepoIds: ['repo'] })
  expect(await registry.list(desktop, 'tree')).toEqual([])
  const [target] = await registry.list(device, 'folder:b')
  if (!target) {
    throw new Error('Missing notebook contribution')
  }
  expect(await registry.save(device, 'folder:b', target, session, debate, fields)).toEqual({
    reference: 'note-1'
  })
  expect(invokeCommand).toHaveBeenCalledWith(
    'save',
    { ...fields, version: 1, projectKey: 'folder:b' },
    {
      kind: 'consult',
      projectKeys: ['folder:b'],
      subject: expect.stringMatching(/^[a-f0-9]{64}$/)
    }
  )
  await registry.save(desktop, 'folder:b', target, session, debate, fields)
  expect(invokeCommand.mock.calls[1]?.[2]).toEqual(invokeCommand.mock.calls[0]?.[2])
  vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
  await expect(registry.save(device, 'folder:b', target, session, debate, fields)).rejects.toThrow(
    'scope_denied'
  )
  reload = true
  await expect(registry.save(desktop, 'folder:b', target, session, debate, fields)).rejects.toThrow(
    'scope_denied'
  )
  expect(invokeCommand).toHaveBeenCalledTimes(2)
})

it('shares only reviewed bot actions and checks the live session and grants across worker activation', async () => {
  const declaration = {
    ...notebook,
    requires: { ...notebook.requires, botActions: 1 },
    contributes: { ...notebook.contributes, botActions: ['append'] }
  }
  expect(
    pluginManifestSchema.safeParse({ ...declaration, requires: notebook.requires }).success
  ).toBe(false)
  const generation = '84966870-f316-4cc3-8cc1-38dfb17c8246'
  const current = { ...plugin, generation, manifest: pluginManifestSchema.parse(declaration) }
  const fingerprint = (names: string[]) => {
    const manifest = pluginManifestSchema.parse({
      ...declaration,
      contributes: { ...declaration.contributes, botActions: names }
    })
    const result = authorizeSource({ ...current, manifest, isDev: true }, '/notebook', {
      projectGrants: { [plugin.pluginKey]: ['folder:b'] }
    })
    if ('error' in result) {
      throw new Error(result.error)
    }
    return result.consentFingerprint
  }
  expect(fingerprint(['append'])).not.toBe(fingerprint(['append', 'erase']))
  const role = {
    botId: 'bot-a',
    sessionId: 'private-session',
    chatId: 'chat',
    origin: 'owner' as const
  }
  let active = true
  const sessions = { roleOf: () => role, isRunnable: () => active }
  const invoke = vi.fn(async (_id: string, args: unknown, _caller?: PluginInvocation) =>
    toolRequest.parse(args).method === 'list'
      ? {
          skill: { name: 'notes', instructions: 'Take notes.' },
          tools: ['append', 'erase'].map((name) => ({
            name,
            description: name,
            inputSchema: { type: 'object', properties: {} }
          }))
        }
      : { ok: true, value: 'added' }
  )
  let duringActivation = () => {}
  const controller = {
    ensure: async () => {
      duringActivation()
      return {
        commands: ['catalog'],
        invokeCommand: invoke,
        deliverEvent: vi.fn(),
        lastActivityAt: () => 0,
        inFlightCount: () => 0,
        dispose: async () => {},
        kill: vi.fn(),
        onExit: vi.fn()
      }
    }
  }
  let enabled = true
  installBotActionHost({
    whenReady: async () => {},
    findValidPlugin: (key) => (key === plugin.pluginKey ? current : null),
    activationState: () => (enabled ? 'approved' : 'disabled'),
    invokeCommand: (key, id, input, caller, _verify, check) =>
      invokePluginCommand(
        controller,
        () => (enabled ? current : null),
        key,
        id,
        input,
        caller,
        undefined,
        check
      )
  })
  const params = {
    pluginKey: plugin.pluginKey,
    projectKey: request.projectKey,
    generation,
    name: request.name,
    version: 1 as const,
    input: request.input
  }
  const list = () => botPluginActions(sessions, role)
  const run = () => botPluginActions(sessions, role, params)
  try {
    vi.stubEnv('QUIRKY_PLUGIN_BOT_SCOPES', '{"lab.notebook":{"folder:b":["bot-a"]}}')
    vi.stubEnv('QUIRKY_BOT_PLUGIN_SCOPES', '{}')
    expect(await list()).toEqual([])
    await expect(run()).rejects.toThrow('scope_denied')
    const grant = () =>
      vi.stubEnv('QUIRKY_BOT_PLUGIN_SCOPES', '{"bot-a":{"lab.notebook":["folder:b"]}}')
    grant()
    expect(await list()).toEqual([
      expect.objectContaining({ name: 'append', generation, projectKey: 'folder:b' })
    ])
    expect(await run()).toEqual({ ok: true, value: 'added' })
    expect(invoke.mock.lastCall?.[2]).toEqual({
      kind: 'bot',
      subject: expect.stringMatching(/^[a-f0-9]{64}$/),
      projectKeys: ['folder:b']
    })
    invoke.mockClear()
    for (const patch of [{ name: 'erase' }, { projectKey: 'project:a' }, { generation: 'old' }]) {
      await expect(botPluginActions(sessions, role, { ...params, ...patch })).rejects.toThrow(
        'scope_denied'
      )
    }
    enabled = false
    expect(await list()).toEqual([])
    await expect(run()).rejects.toThrow('scope_denied')
    enabled = true
    duringActivation = () => {
      vi.stubEnv('QUIRKY_BOT_PLUGIN_SCOPES', '{}')
    }
    await expect(run()).rejects.toThrow('scope_denied')
    grant()
    duringActivation = () => {
      active = false
    }
    await expect(run()).rejects.toThrow('scope_denied')
    expect(invoke).not.toHaveBeenCalled()
  } finally {
    installBotActionHost(null)
  }
})

it('publishes only dedicated main-panel shortcuts without adding a worker entry point', () => {
  const shortcut = { id: 'compose', title: 'Write a note', context: 'worktree', openPanel: 'notes' }
  const definition = {
    ...notebook,
    requires: { ...notebook.requires, 'panels.shortcuts': 1 },
    contributes: {
      ...notebook.contributes,
      panels: [{ id: 'notes', title: 'Notes', entry: 'notes.html', location: 'main' }],
      commands: [...notebook.contributes.commands, shortcut],
      keybindings: [{ command: 'compose', key: 'Mod+Alt+N' }]
    }
  }
  const contextual = {
    ...definition,
    requires: { ...definition.requires, editorLocation: 1 },
    capabilities: [...definition.capabilities, { kind: 'editorLocation:read' }],
    contributes: {
      ...definition.contributes,
      commands: [...notebook.contributes.commands, { ...shortcut, selection: 'editor' }]
    }
  }
  expect(pluginManifestSchema.safeParse(contextual).success).toBe(true)
  for (const overrides of [
    { capabilities: definition.capabilities },
    { requires: definition.requires },
    { contributes: definition.contributes },
    { capabilities: [{ kind: 'editorLocation:read' }] }
  ]) {
    expect(pluginManifestSchema.safeParse({ ...contextual, ...overrides }).success).toBe(false)
  }
  const ranged = {
    ...contextual,
    requires: { ...contextual.requires, 'editorLocation.range': 1 },
    contributes: {
      ...contextual.contributes,
      commands: [...notebook.contributes.commands, { ...shortcut, selection: 'editorRange' }]
    }
  }
  expect(pluginManifestSchema.safeParse(ranged).success).toBe(true)
  for (const overrides of [
    { requires: contextual.requires },
    { contributes: contextual.contributes }
  ]) {
    expect(pluginManifestSchema.safeParse({ ...ranged, ...overrides }).success).toBe(false)
  }
  const notes = { ...plugin, manifest: pluginManifestSchema.parse(definition) }
  const registry = new PluginCommandRegistry()
  registry.reconcile([notes], () => true)
  expect(registry.list().find((c) => c.id === 'compose')).toMatchObject({
    handler: { type: 'panel', panelId: 'notes' },
    keybindings: [{ key: 'Mod+Alt+N', when: 'worktree' }]
  })
  expect(buildPluginWorkerSpawnSpec(notes, []).prepare?.commands).toEqual(['catalog', 'purge'])
  expect(() => assertPluginWorkerCommand(notes, 'compose')).toThrow('scope_denied')
  registry.reconcile([notes], () => false)
  expect(registry.list()).toEqual([])
  for (const changes of [
    { requires: notebook.requires },
    { pluginApi: 1 },
    { contributes: { ...definition.contributes, panels: [] } },
    {
      contributes: {
        ...definition.contributes,
        keybindings: [{ command: 'purge', key: 'Mod+Alt+N' }]
      }
    },
    ...[
      { internal: true },
      { context: 'global' },
      { action: 'view.tasks' },
      { openPanel: 'other' }
    ].map((change) => ({
      contributes: {
        ...definition.contributes,
        commands: [...notebook.contributes.commands, { ...shortcut, ...change }]
      }
    }))
  ]) {
    expect(pluginManifestSchema.safeParse({ ...definition, ...changes }).success).toBe(false)
  }
})

it('reviews navigation separately from project access and development panel edits', () => {
  const fingerprint = (hash: string, key = 'Mod+Alt+J', panelId = 'notes') => {
    const manifest = pluginManifestSchema.parse({
      ...notebook,
      capabilities: [],
      requires: { commands: 1, 'panels.shortcuts': 1 },
      contributes: {
        panels: ['notes', 'archive'].map((id) => ({
          id,
          title: id,
          entry: `${id}.html`,
          location: 'main'
        })),
        commands: [
          { id: 'compose', title: 'Write a note', context: 'worktree', openPanel: panelId }
        ],
        keybindings: [{ command: 'compose', key }]
      }
    })
    const unscoped = {
      ...plugin,
      projectScopes: undefined,
      manifest,
      isDev: true,
      consentContentHash: hash
    }
    const result = authorizeSource(unscoped, '/notebook', {})
    if ('error' in result) {
      throw new Error(result.error)
    }
    expect(result.projectId).toBeUndefined()
    expect(result.projectScopes).toBeUndefined()
    expect(result.consentContentHash).toBe(hash)
    return result.consentFingerprint
  }
  expect(fingerprint('initial')).toBe(fingerprint('edit'))
  expect(fingerprint('edit')).not.toBe(fingerprint('edit', 'Mod+Shift+K'))
  expect(fingerprint('edit')).not.toBe(fingerprint('edit', 'Mod+Alt+J', 'archive'))
  expect(authorizeSource({ ...plugin, projectScopes: undefined }, '/notebook', {})).toHaveProperty(
    'error'
  )
})

it('requires an authenticated project selector and the named main panel for contextual notebook slots', () => {
  const slot = {
    id: 'notebook.file',
    title: 'Notes',
    command: 'visit',
    location: 'status',
    when: 'workspace',
    icon: 'list',
    panel: 'notes'
  }
  const definition = {
    ...notebook,
    capabilities: [...notebook.capabilities, { kind: 'panel:invoke' }],
    requires: { ...notebook.requires, 'ui.slots': 1, 'panels.slots': 1, 'panels.project': 1 },
    contributes: {
      ...notebook.contributes,
      commands: [
        ...notebook.contributes.commands,
        { id: 'visit', title: 'Visit notebook' },
        { id: 'choose', title: 'Choose a notebook' }
      ],
      panelCommands: [{ id: 'choose', access: 'projects' }],
      panels: [{ id: 'notes', title: 'Notes', entry: 'home.html', location: 'main' }],
      slots: [slot]
    }
  }
  expect(pluginManifestSchema.safeParse(definition).success).toBe(true)
  const settingsSlot = {
    ...slot,
    location: 'projectSettings',
    when: 'always',
    keywords: ['journal']
  }
  const projectSettings = {
    ...definition,
    requires: { ...definition.requires, 'panels.settings': 1 },
    contributes: { ...definition.contributes, slots: [settingsSlot] }
  }
  expect(pluginManifestSchema.safeParse(projectSettings).success).toBe(true)
  expect(
    pluginManifestSchema.safeParse({ ...projectSettings, requires: definition.requires }).success
  ).toBe(false)
  expect(
    pluginManifestSchema.safeParse({
      ...projectSettings,
      contributes: {
        ...definition.contributes,
        slots: [{ ...settingsSlot, keywords: Array(13).fill('term') }]
      }
    }).success
  ).toBe(false)
  for (const location of ['project', 'group']) {
    const menu = { ...slot, location, when: 'always' }
    const contributes = { ...definition.contributes, slots: [menu] }
    expect(pluginManifestSchema.safeParse({ ...definition, contributes }).success).toBe(false)
    const requires = { ...definition.requires, 'panels.menus': 1 }
    expect(pluginManifestSchema.safeParse({ ...definition, requires, contributes }).success).toBe(
      true
    )
    expect(
      pluginManifestSchema.safeParse({
        ...definition,
        requires,
        contributes: { ...contributes, slots: [{ ...menu, panel: undefined }] }
      }).success
    ).toBe(false)
  }
  for (const changes of [
    { requires: { ...definition.requires, 'panels.slots': 2 } },
    { requires: { ...notebook.requires, 'panels.project': 1, 'ui.slots': 1 } },
    { contributes: { ...definition.contributes, panelCommands: [] } },
    { contributes: { ...definition.contributes, slots: [{ ...slot, panel: 'archive' }] } }
  ]) {
    expect(pluginManifestSchema.safeParse({ ...definition, ...changes }).success).toBe(false)
  }
})

it('limits sidebar reads to approved projects and keeps the ordinary panel result usable on paired devices', async () => {
  const selector = 'panel.projects'
  const panel = {
    ...plugin,
    manifest: pluginManifestSchema.parse({
      ...notebook,
      requires: {
        ...notebook.requires,
        'panels.project': 1,
        'panels.slots': 1,
        'ui.slots': 1,
        sidebar: 1
      },
      capabilities: [
        ...notebook.capabilities,
        { kind: 'panel:invoke' },
        { kind: 'sidebar:contribute' }
      ],
      contributes: {
        ...notebook.contributes,
        commands: [
          ...notebook.contributes.commands,
          { id: 'open', title: 'Open notes' },
          { id: selector, title: 'List project resources', internal: true }
        ],
        panelCommands: [{ id: selector, access: 'projects' }],
        panels: [{ id: 'notes', title: 'Notes', entry: 'notes.html', location: 'main' }],
        slots: [
          {
            id: 'notes.workspace',
            location: 'workspace',
            when: 'workspace',
            title: 'Notes',
            icon: 'list',
            panel: 'notes',
            command: 'open',
            sidebar: { command: selector }
          }
        ]
      }
    })
  }
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { 'lab.notebook': ['folder:b', 'project:c'] } })
  )
  const invoke = vi.fn(async (_command: string, _args?: unknown, invocation?: PluginInvocation) => {
    const projects = invocation?.projectKeys ?? []
    return {
      projects,
      sidebarItems: projects.map((projectKey) => ({
        projectKey,
        resourceId: 'notes',
        title: 'Notes'
      }))
    }
  })
  const controller = {
    ensure: async () => ({
      commands: [selector],
      invokeCommand: invoke,
      deliverEvent: vi.fn(),
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: vi.fn(),
      onExit: vi.fn()
    })
  }
  const desktop = { kind: 'desktop' as const, subject: 'owner' }
  const run = (caller: typeof desktop | typeof device, args: unknown = {}) =>
    invokePluginCommand(controller, () => panel, panel.pluginKey, selector, args, caller)
  await expect(run(desktop)).resolves.toEqual({
    projects: ['project:a', 'folder:b'],
    sidebarItems: [
      { projectKey: 'project:a', resourceId: 'notes', title: 'Notes' },
      { projectKey: 'folder:b', resourceId: 'notes', title: 'Notes' }
    ]
  })
  await expect(run(device)).resolves.toEqual({ projects: ['folder:b'] })
  await expect(run(desktop, { workspaceKey: 'folder:x' })).rejects.toThrow()

  invoke.mockClear()
  const starting = run(device)
  vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
  await expect(starting).rejects.toThrow('scope_denied')
  expect(invoke).not.toHaveBeenCalled()
})

it('keeps automatic notebook badges private and bound to one project', () => {
  const panel = { id: 'pages', title: 'Pages', entry: 'pages.html', location: 'main', dock: true }
  const declaration = {
    ...notebook,
    requires: { ...notebook.requires, 'panels.project': 1, 'panels.badges': 1, 'panels.dock': 1 },
    capabilities: [...notebook.capabilities, { kind: 'panel:invoke' }],
    contributes: {
      ...notebook.contributes,
      commands: [
        ...notebook.contributes.commands,
        { id: 'count', title: 'Unread', internal: true }
      ],
      panelCommands: [{ id: 'count', access: 'project' }],
      panels: [{ ...panel, badge: { command: 'count', label: '{count} unread' } }]
    }
  }
  const manifest = pluginManifestSchema.parse(declaration)
  const owner = { kind: 'desktop' as const, subject: 'owner' }
  expect(
    scopedPanelCaller({ ...plugin, manifest }, 'count', { projectKey: 'folder:b' }, owner)
      ?.projectKeys
  ).toEqual(['folder:b'])
  expect(() =>
    scopedPanelCaller({ ...plugin, manifest }, 'count', { projectKey: 'folder:x' }, owner)
  ).toThrow('scope_denied')
  expect(
    pluginManifestSchema.safeParse({
      ...declaration,
      requires: { ...notebook.requires, 'panels.project': 1 }
    }).success
  ).toBe(false)
  for (const override of [
    { panels: [{ ...panel, location: 'sidebar' }] },
    { panelCommands: [{ id: 'count', access: 'projects' }] },
    { commands: [...notebook.contributes.commands, { id: 'count', title: 'Unread' }] },
    { panels: [{ ...panel, badge: { command: 'count', label: 'Unread' } }] },
    {
      panels: [{ ...panel, badge: { command: 'count', label: '{count} unread', slot: 'missing' } }]
    }
  ]) {
    expect(
      pluginManifestSchema.safeParse({
        ...declaration,
        contributes: { ...declaration.contributes, ...override }
      }).success
    ).toBe(false)
  }
})
