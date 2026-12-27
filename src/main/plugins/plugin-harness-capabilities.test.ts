import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { toolRequest } from '../../shared/plugins/plugin-tools'
import { invokePluginCommand } from './plugin-command-invocation'
import { pluginHarnessCapabilities, pluginHarnessSources } from './plugin-harness-capabilities'

const { signal } = new AbortController()
const FOLDER_CHAT = {
  host: 'local',
  workspace: 'folder:notes',
  workspaceKind: 'folder',
  session: 'chat-1'
} as const
const WORKTREE_CHAT = {
  ...FOLDER_CHAT,
  workspace: 'repo-1::/work/one',
  workspaceKind: 'git-worktree'
} as const
const ANY = { query: null, task: null }

function setup(projectScopes: string[]) {
  const manifest = pluginManifestSchema.parse({
    ...JSON.parse(
      readFileSync(new URL('../../../plugins/issues/quirky-plugin.json', import.meta.url), 'utf8')
    ),
    engines: { quirky: '>=2.0.0' }
  })
  const plugin = {
    pluginKey: 'quirky.issues',
    rootDir: '/issues',
    manifest,
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: false,
    generation: randomUUID(),
    projectScopes
  }
  const worker = vi.fn(async (_command: string, args: unknown): Promise<unknown> => {
    const request = toolRequest.parse(args)
    return request.method === 'call'
      ? { ok: true, value: { from: request.projectKey } }
      : {
          skill: { name: 'issues', instructions: 'Read issues.' },
          tools: ['show', 'comment'].map((name) => ({
            name,
            description: name,
            inputSchema: { type: 'object', properties: {} }
          }))
        }
  })
  const controller = {
    ensure: async () => ({
      commands: manifest.contributes.commands.map(({ id }) => id),
      deliverEvent: () => {},
      invokeCommand: worker,
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      kill: () => {},
      onExit: () => {},
      dispose: async () => {}
    })
  }
  const source = pluginHarnessCapabilities({
    options: {
      projectCatalog: async () => ({
        projects: [{ id: 'one', displayName: 'One', sourceRepoIds: ['repo-1'] }],
        folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
        repos: [{ id: 'repo-1', projectGroupId: null }],
        groups: [],
        worktrees: [{ id: WORKTREE_CHAT.workspace, repoId: 'repo-1', projectId: 'one' }]
      })
    },
    whenReady: async () => {},
    getDiscovered: () => [plugin],
    findValidPlugin: () => plugin,
    activationState: () => 'approved',
    invokeCommand: (key, command, args, caller) =>
      invokePluginCommand(controller, () => plugin, key, command, args, caller)
  })
  const calls = () =>
    worker.mock.calls.filter(([, args]) => toolRequest.parse(args).method === 'call')
  return { plugin, worker, source, calls }
}

it('tells declared reads from tools that change something', async () => {
  const { source } = setup(['folder:notes'])
  const { capabilities, complete } = await source.list(FOLDER_CHAT, ANY, signal)

  expect(capabilities.map(({ name, access }) => [name, access])).toEqual([
    ['show', 'read'],
    ['comment', 'write']
  ])
  expect(complete).toBe(true)
  await expect(
    source.read(FOLDER_CHAT, capabilities[1]?.id ?? '', {}, signal)
  ).resolves.toMatchObject({ kind: 'refused' })
})

it.each([
  ['folder', FOLDER_CHAT, 'folder:notes'],
  ['git worktree', WORKTREE_CHAT, 'project:one']
])('reads for the project a chat in a %s belongs to', async (_kind, chat, scope) => {
  const { source } = setup(['folder:notes', 'project:one'])
  const { capabilities } = await source.list(chat, ANY, signal)

  await expect(source.read(chat, capabilities[0]?.id ?? '', {}, signal)).resolves.toEqual({
    kind: 'result',
    text: JSON.stringify({ from: scope })
  })
})

it('offers and reads nothing for a chat outside the granted projects', async () => {
  const { source, calls } = setup(['project:one'])
  const [found] = (await source.list(WORKTREE_CHAT, ANY, signal)).capabilities

  expect(await source.findable(FOLDER_CHAT)).toBe(false)
  expect((await source.list(FOLDER_CHAT, ANY, signal)).capabilities).toEqual([])
  await expect(source.read(FOLDER_CHAT, found?.id ?? '', {}, signal)).resolves.toEqual({
    kind: 'refused',
    reason: 'not-granted'
  })
  expect(calls()).toEqual([])
})

it('refuses a tool listed before its grant was taken back or its plugin changed', async () => {
  const { source, plugin, calls } = setup(['folder:notes'])
  const [found] = (await source.list(FOLDER_CHAT, ANY, signal)).capabilities
  const read = () => source.read(FOLDER_CHAT, found?.id ?? '', {}, signal)

  plugin.projectScopes = []
  await expect(read()).resolves.toEqual({ kind: 'refused', reason: 'not-granted' })
  plugin.projectScopes = ['folder:notes']
  plugin.generation = randomUUID()
  await expect(read()).resolves.toEqual({ kind: 'refused', reason: 'changed' })
  expect(calls()).toEqual([])
})

it('keeps a result back when the grant goes while the tool runs', async () => {
  const { source, plugin, worker } = setup(['folder:notes'])
  const [found] = (await source.list(FOLDER_CHAT, ANY, signal)).capabilities
  worker.mockImplementationOnce(async () => {
    plugin.projectScopes = []
    return { ok: true, value: 'private' }
  })

  await expect(source.read(FOLDER_CHAT, found?.id ?? '', {}, signal)).resolves.toEqual({
    kind: 'refused',
    reason: 'not-granted'
  })
})

it('says when a plugin that declares reads lists none', async () => {
  const { source, worker } = setup(['folder:notes'])
  worker.mockRejectedValueOnce(new Error('the worker did not start'))
  await expect(source.list(FOLDER_CHAT, ANY, signal)).resolves.toEqual({
    capabilities: [],
    complete: false
  })
})

describe('the licensed agent-manifest source', () => {
  function manifestHost(read: () => Promise<unknown>, present: boolean) {
    const plugin = { pluginKey: 'quirky.project-resources', projectScopes: ['project:one'] }
    const providers = { read: vi.fn(read) }
    const host = {
      options: {
        projectCatalog: async () => ({
          projects: [{ id: 'one', displayName: 'One', sourceRepoIds: ['repo-1'] }],
          folders: [],
          repos: [{ id: 'repo-1', projectGroupId: null }],
          groups: [],
          worktrees: [{ id: WORKTREE_CHAT.workspace, repoId: 'repo-1', projectId: 'one' }]
        })
      },
      whenReady: async () => {},
      getDiscovered: () => [plugin],
      findValidPlugin: () => (present ? plugin : null),
      activationState: () => 'approved',
      providers
    }
    // SAFETY: the fake carries only the fields the manifest source reads.
    const sources = pluginHarnessSources(host as never)
    return { sources, providers }
  }

  it('answers unavailable without asking when no provider is present', async () => {
    const { sources, providers } = manifestHost(
      async () => ({ available: true, result: {} }),
      false
    )
    await expect(sources.agentManifest?.(WORKTREE_CHAT)).resolves.toEqual({ status: 'unavailable' })
    expect(providers.read).not.toHaveBeenCalled()
  })

  it('blocks on a first-read timeout and on a malformed answer from an approved provider', async () => {
    vi.useFakeTimers()
    try {
      const slow = manifestHost(() => new Promise(() => {}), true)
      const pending = slow.sources.agentManifest?.(WORKTREE_CHAT)
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(pending).resolves.toEqual({ status: 'denied' })
    } finally {
      vi.useRealTimers()
    }
    const malformed = manifestHost(async () => ({ available: true, result: { bogus: 1 } }), true)
    await expect(malformed.sources.agentManifest?.(WORKTREE_CHAT)).resolves.toEqual({
      status: 'denied'
    })
  })

  it('passes a well-formed manifest through', async () => {
    const item = {
      resourceId: 'res_1',
      kind: 'snippet',
      policy: 'on-demand',
      disposition: 'handle-offered',
      revision: 1,
      bindingRevision: 1,
      deliveredBytes: 0,
      readCostBytes: 3,
      instructionAuthority: 'none',
      handle: 'res-handle-x'
    }
    const { sources } = manifestHost(
      async () => ({
        available: true,
        result: {
          ok: true,
          value: { manifest: { unresolved: [] }, agentManifest: [item], checkedAt: 7 }
        }
      }),
      true
    )
    await expect(sources.agentManifest?.(WORKTREE_CHAT)).resolves.toEqual({
      status: 'available',
      items: [item],
      unresolved: [],
      checkedAt: 7
    })
  })

  it('denies a refused or nested-malformed provider answer without falling back', async function () {
    const refused = manifestHost(async function () {
      return {
        available: true,
        result: { ok: false, code: 'unknown_workspace', message: 'no such workspace' }
      }
    }, true)
    await expect(refused.sources.agentManifest?.(WORKTREE_CHAT)).resolves.toEqual({
      status: 'denied'
    })
    const nested = manifestHost(async function () {
      return {
        available: true,
        result: { ok: true, value: { manifest: { unresolved: [] } } }
      }
    }, true)
    await expect(nested.sources.agentManifest?.(WORKTREE_CHAT)).resolves.toEqual({
      status: 'denied'
    })
    const bare = manifestHost(async function () {
      return {
        available: true,
        result: { manifest: { unresolved: [] }, agentManifest: [], checkedAt: 7 }
      }
    }, true)
    await expect(bare.sources.agentManifest?.(WORKTREE_CHAT)).resolves.toEqual({
      status: 'denied'
    })
  })
})
