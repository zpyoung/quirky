import { expect, it, vi } from 'vitest'
import type { PluginCaller } from '../../shared/plugins/plugin-host-protocol'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { invokePluginCommand } from './plugin-command-invocation'

const PROJECT = 'folder:b'
const owner = { kind: 'desktop', subject: 'owner' } as const
const inPanel = { ...owner, panel: true } as const

/** What the worker learns about the caller when a panel or a client invokes this command. */
async function sentTo(requires: Record<string, number>, commandId: string, caller: PluginCaller) {
  const plugin = {
    pluginKey: 'lab.notebook',
    rootDir: '/notebook',
    isDev: false,
    contentHash: null,
    consentFingerprint: '',
    generation: 'one',
    projectScopes: [PROJECT],
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      pluginApi: 2,
      publisher: 'lab',
      id: 'notebook',
      name: 'Notebook',
      version: '1.0.0',
      engines: { quirky: '>=2.0.0' },
      main: 'worker.mjs',
      requires: {
        commands: 1,
        projects: 1,
        invocation: 1,
        tools: 1,
        'panels.project': 1,
        ...requires
      },
      capabilities: [{ kind: 'projects:read' }, { kind: 'panel:invoke' }],
      contributes: {
        commands: [
          { id: 'catalog', title: 'Tools' },
          { id: 'purge', title: 'Purge' },
          { id: 'edit', title: 'Add a line', internal: true }
        ],
        tools: 'catalog',
        panelCommands: [{ id: 'edit', access: 'project' }]
      }
    })
  }
  const invokeCommand = vi.fn(async (..._call: unknown[]) => ({ ok: true, value: null }))
  const worker = {
    commands: ['catalog', 'purge', 'edit'],
    invokeCommand,
    deliverEvent: vi.fn(),
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: vi.fn(),
    onExit: vi.fn()
  }
  await invokePluginCommand(
    { ensure: async () => worker },
    () => plugin,
    plugin.pluginKey,
    commandId,
    { method: 'call', projectKey: PROJECT, name: 'append', input: {} },
    caller
  )
  return invokeCommand.mock.calls[0]?.[2]
}

it('says that a panel session sent a command only to a panel command that asks for it', async () => {
  const session = { 'panels.session': 1 }
  const stamped = { ...inPanel, projectKeys: [PROJECT] }
  const plain = { ...owner, projectKeys: [PROJECT] }

  expect(await sentTo(session, 'edit', inPanel)).toStrictEqual(stamped)
  expect(await sentTo(session, 'edit', owner)).toStrictEqual(plain)
  expect(await sentTo({}, 'edit', inPanel)).toStrictEqual(plain)
  expect(await sentTo(session, 'catalog', inPanel)).toStrictEqual(plain)
  expect(await sentTo(session, 'purge', inPanel)).toStrictEqual(plain)
})
