import { afterEach, expect, it, vi } from 'vitest'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { invokePluginCommand } from './plugin-command-invocation'
import { buildPluginWorkerSpawnSpec } from './plugin-worker-spawn-spec'

const PLUGIN_KEY = 'lab.notebook'
const SEARCH = 'notes.search'
const device = { kind: 'paired-device' as const, subject: 'phone' }
const plugin = {
  pluginKey: PLUGIN_KEY,
  rootDir: '/plugin',
  consentFingerprint: 'approved',
  contentHash: null,
  generation: 'one',
  isDev: true,
  projectScopes: ['project:a', 'folder:b'],
  manifest: pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 2,
    publisher: 'lab',
    id: 'notebook',
    name: 'Notebook',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    main: 'worker.mjs',
    requires: {
      commands: 1,
      invocation: 1,
      projects: 1,
      'panels.project': 1,
      'panels.slots': 1,
      'ui.slots': 1,
      search: 1
    },
    capabilities: ['projects:read', 'panel:invoke', 'search:contribute'].map((kind) => ({ kind })),
    contributes: {
      panels: [{ id: 'notes', title: 'Notes', entry: 'notes.html', location: 'main' }],
      commands: [
        { id: 'open', title: 'Open notes' },
        { id: 'panel.projects', title: 'List projects', internal: true },
        { id: SEARCH, title: 'Search notes', internal: true }
      ],
      panelCommands: [
        { id: 'panel.projects', access: 'projects' },
        { id: SEARCH, access: 'search' }
      ],
      slots: [
        {
          id: 'notes.workspace',
          location: 'workspace',
          when: 'workspace',
          title: 'Notes',
          icon: 'list',
          panel: 'notes',
          command: 'open',
          search: { command: SEARCH }
        }
      ]
    }
  })
}

afterEach(() => vi.unstubAllEnvs())

it('searches only the granted projects a caller names and refuses a result from any other', async () => {
  vi.stubEnv(
    'QUIRKY_PLUGIN_DEVICE_SCOPES',
    JSON.stringify({ phone: { [PLUGIN_KEY]: ['folder:b', 'project:c'] } })
  )
  const found = (projectKeys: string[]) => ({
    ok: true,
    value: {
      items: projectKeys.map((projectKey) => ({
        route: `note-in-${projectKey}`,
        projectKey,
        project: 'Notes',
        title: 'Notes',
        matches: [],
        uses: [],
        useCount: 0
      })),
      total: projectKeys.length,
      nextCursor: null
    }
  })
  const invoke = vi.fn(async (_command: string, _args?: unknown, invocation?: PluginInvocation) =>
    found(invocation?.projectKeys ?? [])
  )
  const controller = {
    ensure: async () => ({
      commands: [SEARCH],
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
  const run = (caller: typeof desktop | typeof device, input: object = {}) =>
    invokePluginCommand(
      controller,
      () => plugin,
      PLUGIN_KEY,
      SEARCH,
      { query: 'costs', ...input },
      caller
    )
  await expect(run(desktop)).resolves.toEqual(found(['project:a', 'folder:b']))
  await expect(run(desktop, { projectKeys: ['folder:b', 'project:c'] })).resolves.toEqual(
    found(['folder:b'])
  )
  await expect(run(device)).resolves.toEqual(found(['folder:b']))
  await expect(run(device, { projectKeys: ['project:a'] })).resolves.toEqual(found([]))
  await expect(run(desktop, { query: '' })).rejects.toThrow()

  invoke.mockResolvedValueOnce(found(['project:a']))
  await expect(run(device)).rejects.toThrow('scope_denied')
  invoke.mockImplementationOnce(async () => {
    vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', '{}')
    return found(['folder:b'])
  })
  await expect(run(device)).rejects.toThrow('scope_denied')
  await expect(run(device)).resolves.toEqual(found([]))

  const thrown = 'Error: no such note\n    at read (/Users/ada/plugins/worker.mjs:4:2)'
  invoke.mockRejectedValue(new Error(thrown))
  await expect(run(desktop)).rejects.toThrow(thrown)
  await expect(run(device)).rejects.toThrow('Error: no such note\n    at read ([redacted-path])')
})

it('gives a search only the read-only host methods, like every other command that only looks', () => {
  expect(buildPluginWorkerSpawnSpec(plugin, []).prepare?.readOnly).toEqual([
    'panel.projects',
    SEARCH
  ])
})
