import { afterEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerHandle } from './plugin-host-process'
import type { ProjectIdentities } from './plugin-project-scopes'
import { createProviderReads } from './plugin-provider-read'
import { buildPluginWorkerSpawnSpec } from './plugin-worker-spawn-spec'

const projectKey = 'folder:notes'
const request = { pluginKey: 'lab.index', name: 'trace', version: 1, projectKey, input: { q: 'a' } }
const desktop = { kind: 'desktop' as const, subject: 'trusted-local:desktop' }
const phone = { kind: 'paired-device' as const, subject: 'phone' }

afterEach(() => vi.unstubAllEnvs())

function provider(id = 'index', publisher = 'lab'): ValidDiscoveredPlugin {
  return {
    pluginKey: `${publisher}.${id}`,
    rootDir: '/index',
    isDev: false,
    contentHash: null,
    projectScopes: [projectKey],
    generation: 'one',
    consentFingerprint: 'approved',
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      pluginApi: 2,
      publisher,
      id,
      name: id,
      version: '1.0.0',
      main: 'worker.mjs',
      engines: { quirky: '>=2.0.0' },
      requires: { commands: 1, projects: 1, invocation: 1, requests: 1 },
      capabilities: [{ kind: 'projects:read' }],
      contributes: {
        provides: [
          { name: 'trace', version: 1, handler: 'trace', consumers: ['quirky.host'] },
          { name: 'save', version: 1, handler: 'save', consumers: ['lab.notes'] }
        ]
      }
    })
  }
}

function host() {
  const state = { current: provider() as ValidDiscoveredPlugin | null }
  const grants: Record<string, string[]> = { 'lab.index': [projectKey] }
  const invokeCommand = vi.fn<PluginWorkerHandle['invokeCommand']>(async () => ({ steps: [] }))
  const ensure = vi.fn(async (): Promise<PluginWorkerHandle> => ({
    commands: [],
    invokeCommand,
    deliverEvent: vi.fn(),
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: vi.fn(),
    onExit: vi.fn()
  }))
  const catalog = vi.fn(async (): Promise<ProjectIdentities> => ({
    projects: [{ id: 'app', displayName: 'App', sourceRepoIds: ['repo'] }],
    repos: [{ id: 'repo', projectGroupId: null }],
    groups: [],
    folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
    worktrees: [{ id: 'repo::/private/app', repoId: 'repo', projectId: 'app' }]
  }))
  const { check, read } = createProviderReads(
    {
      whenReady: async () => {},
      options: { projectGrants: () => grants, projectCatalog: catalog }
    },
    (key) => (key === state.current?.pluginKey ? state.current : null),
    ensure
  )
  return { state, grants, invokeCommand, ensure, catalog, check, read }
}

it('gives a provider the person who asks and the one project they asked about', async () => {
  const { read, invokeCommand } = host()
  await expect(read(request, desktop)).resolves.toEqual({ available: true, result: { steps: [] } })
  expect(invokeCommand).toHaveBeenCalledExactlyOnceWith(
    'trace',
    { q: 'a' },
    { ...desktop, projectKeys: [projectKey] }
  )
})

it('starts no worker for a missing plugin, another version, project or consumer', async () => {
  const { read, ensure } = host()
  await expect(read({ ...request, pluginKey: 'lab.gone' }, desktop)).resolves.toEqual({
    available: false,
    reason: 'not_enabled'
  })
  await expect(read({ ...request, version: 2 }, desktop)).resolves.toEqual({
    available: false,
    reason: 'incompatible'
  })
  await expect(read({ ...request, projectKey: 'folder:other' }, desktop)).rejects.toThrow(
    'scope_denied'
  )
  await expect(read({ ...request, name: 'save' }, desktop)).rejects.toThrow('scope_denied')
  await expect(read({ ...request, input: { q: 'x'.repeat(65536) } }, desktop)).rejects.toThrow(
    'payload_too_large'
  )
  expect(ensure).not.toHaveBeenCalled()
})

it('tells a device without a grant nothing, not even whether the plugin is there', async () => {
  const { read, ensure } = host()
  vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
  for (const pluginKey of ['lab.index', 'lab.gone']) {
    await expect(read({ ...request, pluginKey }, phone)).rejects.toThrow('scope_denied')
  }
  expect(ensure).not.toHaveBeenCalled()
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { 'lab.index': [projectKey] } })
  )
  await expect(read(request, phone)).resolves.toMatchObject({ available: true })
})

it('finds the project of a worktree or a folder workspace, and only within the grants', async () => {
  const { state, grants, read, invokeCommand, ensure, catalog } = host()
  const { projectKey: _project, ...place } = request
  const at = (workspace: string) => read({ ...place, workspace }, phone)
  const app = 'project:app'
  const grant = (...keys: string[]) =>
    vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', JSON.stringify({ phone: { 'lab.index': keys } }))
  state.current = { ...provider(), projectScopes: [projectKey, app] }
  grants['lab.index'] = [projectKey, app]
  grant(projectKey)
  await expect(at('folder:notes')).resolves.toMatchObject({ available: true })
  expect(invokeCommand.mock.calls[0]?.[2]).toMatchObject({ projectKeys: [projectKey] })
  ensure.mockClear()
  for (const workspace of ['repo::/private/app', 'repo::/private/gone', 'folder:gone']) {
    await expect(at(workspace)).rejects.toThrow(/^scope_denied$/)
  }
  expect(ensure).not.toHaveBeenCalled()
  grant(app)
  await expect(at('repo::/private/app')).resolves.toMatchObject({ available: true })
  expect(invokeCommand.mock.calls[1]?.[2]).toMatchObject({ projectKeys: [app] })
  await expect(read({ ...request, workspace: 'folder:notes' }, desktop)).rejects.toThrow()
  catalog.mockRejectedValueOnce(new Error('ENOENT /private/app'))
  await expect(at('repo::/private/app')).rejects.toThrow(/^workspace_unavailable$/)
})

it('drops an answer when the approval, the plugin or a device grant changed meanwhile', async () => {
  const { state, read, invokeCommand } = host()
  const changes = [
    null,
    { ...provider(), generation: 'two' },
    { ...provider(), projectScopes: ['folder:other'] }
  ]
  for (const next of changes) {
    state.current = provider()
    invokeCommand.mockImplementationOnce(async () => {
      state.current = next
      return { steps: [] }
    })
    await expect(read(request, desktop)).rejects.toThrow('stale_generation')
  }
  state.current = provider()
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { 'lab.index': [projectKey] } })
  )
  invokeCommand.mockImplementationOnce(async () => {
    vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
    return { steps: [] }
  })
  await expect(read(request, phone)).rejects.toThrow('scope_denied')
})

it('stops at once when the owner withdraws the project, before the plugin is refreshed', async () => {
  const { grants, read, invokeCommand } = host()
  invokeCommand.mockImplementationOnce(async () => {
    grants['lab.index'] = []
    return { steps: [] }
  })
  await expect(read(request, desktop)).rejects.toThrow('scope_denied')
  await expect(read(request, desktop)).rejects.toThrow('scope_denied')
  expect(invokeCommand).toHaveBeenCalledOnce()
})

it('refuses an answer over 64 KiB', async () => {
  const { read, invokeCommand } = host()
  invokeCommand.mockResolvedValueOnce({ text: 'x'.repeat(65536) })
  await expect(read(request, desktop)).rejects.toThrow('payload_too_large')
})

it('lets handlers for the host only read, and gives the key of the host to no plugin', () => {
  expect(buildPluginWorkerSpawnSpec(provider(), []).prepare?.readOnly).toEqual(['trace'])
  expect(() => provider('host', 'quirky')).toThrow('reserved for the host')
})

it('says who may be shown a kept answer without starting the provider', async () => {
  const { state, grants, check, ensure } = host()
  const { input: _input, ...route } = request
  const first = await check(route, desktop)
  expect(first).toMatchObject({ available: true })
  await expect(check(route, desktop)).resolves.toEqual(first)
  vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
  await expect(check(route, phone)).rejects.toThrow('scope_denied')
  state.current = { ...provider(), contentHash: 'other' }
  await expect(check(route, desktop)).resolves.not.toEqual(first)
  state.current = null
  await expect(check(route, desktop)).resolves.toEqual({ available: false, reason: 'not_enabled' })
  state.current = provider()
  grants['lab.index'] = []
  await expect(check(route, desktop)).rejects.toThrow('scope_denied')
  expect(ensure).not.toHaveBeenCalled()
})
