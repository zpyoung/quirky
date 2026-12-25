import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { toolRequest } from '../../shared/plugins/plugin-tools'
import { pluginImpactProvider } from './plugin-impact-provider'

const CHAT = {
  host: 'local',
  workspace: 'folder:notes',
  workspaceKind: 'folder',
  session: 'chat-1'
} as const
const RAW = JSON.parse(
  readFileSync(
    new URL('../../../plugins/code-intelligence/quirky-plugin.json', import.meta.url),
    'utf8'
  )
)

/** A host with the shipped manifest, whose plugin answers every call with the call itself. */
function setup(contributes: Record<string, unknown> = {}) {
  const manifest = pluginManifestSchema.parse({
    ...RAW,
    engines: { quirky: '>=2.0.0' },
    contributes: { ...RAW.contributes, ...contributes }
  })
  const plugin = {
    pluginKey: 'quirky.code-intelligence',
    rootDir: '/code-intelligence',
    manifest,
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: false,
    generation: 'first',
    projectScopes: ['folder:notes']
  }
  const state = { found: true, approved: true, granted: true }
  const called: string[] = []
  const source = pluginImpactProvider({
    options: {
      projectGrants: () => (state.granted ? { [plugin.pluginKey]: plugin.projectScopes } : {}),
      projectCatalog: async () => ({
        projects: [],
        folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
        repos: [],
        groups: [],
        worktrees: []
      })
    },
    whenReady: async () => {},
    getDiscovered: () => (state.found ? [plugin] : []),
    findValidPlugin: () => plugin,
    activationState: () => (state.approved ? 'approved' : 'disabled'),
    invokeCommand: async (_key, _command, args) => {
      const request = toolRequest.parse(args)
      if (request.method === 'list') {
        return { skill: { name: 'index', instructions: 'Ask.' }, tools: [] }
      }
      called.push(request.name)
      return { ok: true, value: request.input }
    }
  })
  return { plugin, state, called, source }
}

it('finds the shipped plugin for a chat it is granted to, with no later question to offer', async () => {
  const { source } = setup()
  await expect(source.standing(CHAT)).resolves.toEqual({
    status: 'ready',
    provider: {
      pluginKey: 'quirky.code-intelligence',
      name: 'Code Intelligence',
      generation: 'first',
      projectKey: 'folder:notes',
      offers: [],
      others: []
    }
  })
})

it('says why there is no provider', async () => {
  const reason = async ({ source }: ReturnType<typeof setup>) => {
    const standing = await source.standing(CHAT)
    return standing.status === 'unavailable' ? standing.reason : standing.status
  }
  const missing = setup()
  missing.state.found = false
  expect(await reason(missing)).toBe('no-provider')

  const off = setup()
  off.state.approved = false
  expect(await reason(off)).toBe('not-enabled')

  const other = setup()
  other.plugin.projectScopes = ['folder:elsewhere']
  expect(await reason(other)).toBe('not-granted')

  const older = setup({ avatarActions: ['index_status'], avatarReadActions: ['index_status'] })
  expect(await reason(older)).toBe('outdated')
})

it('stops a call once the grant is gone or the plugin is another', async () => {
  const { plugin, called, source } = setup()
  const standing = await source.standing(CHAT)
  if (standing.status !== 'ready') {
    throw new Error(standing.reason)
  }
  const status = () =>
    source.call(CHAT, standing.provider, 'index_status', { workspaceId: 'folder:notes' })
  await expect(status()).resolves.toEqual({
    status: 'ok',
    value: { workspaceId: 'folder:notes' }
  })
  plugin.generation = 'second'
  await expect(status()).resolves.toEqual({ status: 'gone', reason: 'changed' })
  plugin.projectScopes = []
  await expect(status()).resolves.toEqual({ status: 'gone', reason: 'not-granted' })
  expect(called).toEqual(['index_status'])
})

it('stops at once when the owner withdraws a project the plugin still runs with', async () => {
  const { state, called, source } = setup()
  const standing = await source.standing(CHAT)
  if (standing.status !== 'ready') {
    throw new Error(standing.reason)
  }
  state.granted = false
  await expect(source.call(CHAT, standing.provider, 'change_impact', {})).resolves.toEqual({
    status: 'gone',
    reason: 'not-granted'
  })
  await expect(source.standing(CHAT)).resolves.toEqual({
    status: 'unavailable',
    reason: 'not-granted'
  })
  expect(called).toEqual([])
})
