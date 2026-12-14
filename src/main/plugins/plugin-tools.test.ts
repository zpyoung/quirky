import { PluginCommandRegistry } from './plugin-command-registry'
import { afterEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { toolCatalog } from '../../shared/plugins/plugin-tools'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { approvedCatalog } from './plugin-project-scopes'
import {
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

it('limits panel selectors and actions to the current caller and hides private commands', () => {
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
  vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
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
