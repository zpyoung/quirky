import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { toolRequest } from '../../shared/plugins/plugin-tools'
import { pluginOwnershipSource } from './plugin-ownership-source'

const CHAT = {
  host: 'local',
  workspace: 'folder:notes',
  workspaceKind: 'folder',
  session: 'chat-1'
} as const
const RAW = JSON.parse(
  readFileSync(new URL('../../../plugins/ownership/quirky-plugin.json', import.meta.url), 'utf8')
)

/** As 1.0.0 declared itself, before chats could ask it. */
const closedToChats = (declared: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(declared).filter(([name]) => !name.startsWith('avatar')))

/** A host with the shipped manifest, whose plugin refuses every call with the call's name. */
function setup({ id = 'ownership', isOpenToChats = true } = {}) {
  const declared = isOpenToChats ? (part: Record<string, unknown>) => part : closedToChats
  const plugin = {
    pluginKey: `quirky.${id}`,
    rootDir: '/ownership',
    manifest: pluginManifestSchema.parse({
      ...RAW,
      id,
      engines: { quirky: '>=2.0.0' },
      requires: declared(RAW.requires),
      contributes: declared(RAW.contributes)
    }),
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: false,
    generation: 'first',
    projectScopes: ['folder:notes']
  }
  const called: string[] = []
  const source = pluginOwnershipSource({
    options: {
      projectGrants: () => ({ [plugin.pluginKey]: plugin.projectScopes }),
      projectCatalog: async () => ({
        projects: [],
        folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
        repos: [],
        groups: [],
        worktrees: []
      })
    },
    whenReady: async () => {},
    getDiscovered: () => [plugin],
    findValidPlugin: () => plugin,
    activationState: () => 'approved',
    invokeCommand: async (_key, _command, args) => {
      const request = toolRequest.parse(args)
      if (request.method === 'list') {
        return { skill: { name: 'ownership', instructions: 'Ask.' }, tools: [] }
      }
      called.push(request.name)
      return { ok: false, code: request.name, message: 'Refused' }
    }
  })
  return { plugin, called, source }
}

it('lets no other plugin decide what holds a chat, whatever it declares', async () => {
  const { source } = setup({ id: 'lookalike' })
  await expect(source.standing(CHAT)).resolves.toEqual({
    status: 'unavailable',
    reason: 'no-provider'
  })
})

it('asks for an update of a version that no chat could ask yet', async () => {
  const { source } = setup({ isOpenToChats: false })
  await expect(source.standing(CHAT)).resolves.toEqual({
    status: 'unavailable',
    reason: 'outdated'
  })
})

it('passes a refusal on by its code, and asks nothing once the grant is gone', async () => {
  const { source, plugin, called } = setup()
  const standing = await source.standing(CHAT)
  if (standing.status !== 'ready') {
    throw new Error(standing.reason)
  }
  const check = () => source.call(CHAT, standing.plugin, 'ownership_check', { consult: false })
  await expect(check()).resolves.toEqual({ status: 'failed', code: 'ownership_check' })
  plugin.projectScopes = []
  await expect(check()).resolves.toEqual({ status: 'gone', reason: 'not-granted' })
  expect(called).toEqual(['ownership_check'])
})
