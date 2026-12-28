import { expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { Store } from '../persistence'
import { CLIENT_UI_METHODS } from '../runtime/rpc/methods/client-ui'
import { PLUGIN_METHODS } from '../runtime/rpc/methods/plugins'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { applyPluginProjectGrants, grantNewProjects } from './plugin-enablement'
import { pluginOwnerOptions } from './plugin-owner'
import {
  currentProjectGrants,
  normalizeProjectGrants,
  projectGrantUpdate,
  withdrawalsOf
} from './plugin-project-scopes'
import type { PluginService } from './plugin-service'
import { authorizeSource } from './plugin-source-identity'

vi.mock('./plugin-execution-snapshot-owner', () => ({
  executionSnapshotsOwner: () => undefined,
  reconcileOwnedExecutionSnapshots: async () => {}
}))

const pluginKey = 'lab.notebook'
const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  pluginApi: 2,
  id: 'notebook',
  publisher: 'lab',
  name: 'Notebook',
  version: '1.0.0',
  engines: { quirky: '>=1.0.0' },
  main: 'worker.mjs',
  requires: { commands: 1, projects: 1, profile: 1 },
  capabilities: [{ kind: 'projects:read' }, { kind: 'profile:own' }],
  contributes: { commands: [{ id: 'index', title: 'Index notes' }] }
})

function discover(grants: Record<string, string[]>, origin = 'installed') {
  return authorizeSource(
    {
      manifest,
      pluginKey,
      rootDir: '/notebook',
      isDev: false,
      contentHash: null,
      consentFingerprint: ''
    },
    origin,
    { projectGrants: () => grants }
  )
}

function approvable(grants: Record<string, string[]>, origin?: string): ValidDiscoveredPlugin {
  const plugin = discover(grants, origin)
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  return plugin
}

function host(options: { originAfter?: string; approved: boolean }) {
  let origin = 'installed'
  const settings = {
    pluginProjectGrants: { [pluginKey]: ['project:a'] } as Record<string, string[]>,
    pluginProjectWithdrawals: {} as Record<string, Record<string, number>>,
    pluginFutureProjectExclusions: {} as Record<string, string[]>,
    pluginConsents: {} as Record<string, string>
  }
  const current = () => approvable(settings.pluginProjectGrants, origin)
  let plugin = current()
  const before = plugin.consentFingerprint
  if (options.approved) {
    settings.pluginConsents[pluginKey] = before
  }
  const projects = [
    { id: 'a', displayName: 'A' },
    { id: 'b', displayName: 'B' }
  ]
  const folders: { id: string; name: string }[] = []
  const store = {
    getSettings: () => settings,
    updateSettings: (updates: object) => Object.assign(settings, updates),
    getProjects: () => projects,
    getFolderWorkspaces: () => folders
  }
  const reconcileActivationState = vi.fn(async () => {})
  const pluginService = {
    options: {},
    whenReady: async () => {},
    refresh: async () => {
      origin = options.originAfter ?? origin
      plugin = current()
    },
    getDiscovered: () => [plugin],
    findValidPlugin: () => plugin,
    reconcileActivationState
  }
  // SAFETY: the grant path reads only the members stubbed above.
  const owner = store as unknown as Store
  // SAFETY: the grant path reads only the members stubbed above.
  const service = pluginService as unknown as PluginService
  const grant = (projectKeys: string[], autoGrantFuture?: boolean) =>
    applyPluginProjectGrants({
      store: owner,
      pluginService: service,
      pluginKey,
      projectKeys,
      autoGrantFuture
    })
  const reconcile = () => grantNewProjects(owner, service)
  return {
    settings,
    before,
    grant,
    projects,
    folders,
    reconcile,
    current: () => plugin,
    reconcileActivationState
  }
}

it('keeps a plugin awaiting its grant listed without making it runnable', () => {
  expect(discover({})).toMatchObject({ pluginKey, needsProjectGrants: { manifest } })
  expect(discover({})).toHaveProperty('error')
})

it('drops only the malformed stored grants', () => {
  expect(
    normalizeProjectGrants({
      'lab.notebook': ['project:b', 'project:a', 'project:b'],
      'lab.empty': [],
      'lab.wildcard': ['*'],
      'not a key': ['project:a']
    })
  ).toEqual({ 'lab.notebook': ['project:a', 'project:b'] })
})

it('reads owner grants live and lets the environment win', () => {
  vi.stubEnv('QUIRKY_PLUGIN_PROJECT_SCOPES', '{"lab.fixed":["project:env"]}')
  let stored: Record<string, string[]> = {}
  const store = {
    getDataFile: () => '/profile/data.json',
    getSettings: () => ({ pluginProjectGrants: stored })
  }
  const options = pluginOwnerOptions(
    // SAFETY: building the options reads only the two members stubbed above.
    store as unknown as Store,
    // SAFETY: no runtime member is read until a port is called.
    {} as Parameters<typeof pluginOwnerOptions>[1],
    '/user',
    '1.0.0'
  )
  stored = { 'lab.fixed': ['project:a'], 'lab.notebook': ['project:a'] }
  expect(currentProjectGrants(options.projectGrants)).toEqual({
    'lab.fixed': ['project:env'],
    'lab.notebook': ['project:a']
  })
  vi.unstubAllEnvs()
})

it('adds only future projects and folders and respects subsequent withdrawals and opt-out', async () => {
  const { grant, projects, folders, reconcile, current, settings } = host({ approved: true })
  await grant(['project:a'], true)
  projects.push({ id: 'c', displayName: 'C' })
  folders.push({ id: 'f', name: 'Folder' })
  await reconcile()
  expect(current().projectScopes).toEqual(['folder:f', 'project:a', 'project:c'])
  expect(settings.pluginConsents[pluginKey]).toBe(current().consentFingerprint)
  await grant(['project:a', 'folder:f'])
  projects.push({ id: 'd', displayName: 'D' })
  await reconcile()
  expect(current().projectScopes).toEqual(['folder:f', 'project:a', 'project:d'])
  await grant(['project:a', 'folder:f', 'project:d'], false)
  projects.push({ id: 'e', displayName: 'E' })
  await reconcile()
  expect(current().projectScopes).toEqual(['folder:f', 'project:a', 'project:d'])
})

it('does not treat selecting every current project as consent to future access', async () => {
  const { grant, projects, reconcile, current } = host({ approved: true })
  await grant(['project:a', 'project:b'])
  projects.push({ id: 'c', displayName: 'C' })
  await reconcile()
  expect(current().projectScopes).toEqual(['project:a', 'project:b'])
})

it('carries consent over when the grants are the only change', async () => {
  const { settings, grant, current, reconcileActivationState } = host({ approved: true })
  await grant(['project:b'])
  expect(settings.pluginProjectGrants[pluginKey]).toEqual(['project:b'])
  expect(settings.pluginConsents[pluginKey]).toBe(current().consentFingerprint)
  expect(reconcileActivationState).toHaveBeenCalled()
})

it('counts each time a project is taken back, so giving it back is a new approval', async () => {
  const { settings, grant, current } = host({ approved: true })
  const counts = () => {
    const plugin = current()
    const { requires } = plugin.manifest
    const starting = { ...requires, 'sessions.reviewedStart': 1 as const }
    const reader = { ...plugin, manifest: { ...plugin.manifest, requires: starting } }
    return withdrawalsOf(reader, () => settings.pluginProjectWithdrawals)
  }
  await grant(['project:a', 'project:b'])
  expect(counts()).toEqual({ withdrawals: { 'project:a': 0, 'project:b': 0 } })
  await grant(['project:b'])
  await grant(['project:a', 'project:b'])
  expect(counts()).toEqual({ withdrawals: { 'project:a': 1, 'project:b': 0 } })

  // Removing the plugin takes everything back.
  Object.assign(settings, projectGrantUpdate(settings, pluginKey, []))
  expect(settings.pluginProjectGrants).toEqual({})
  await grant(['project:a'])
  expect(counts()).toEqual({ withdrawals: { 'project:a': 2 } })
  expect(withdrawalsOf(current(), () => settings.pluginProjectWithdrawals)).toEqual({})
})

it.each([
  ['something else changed', { approved: true, originAfter: 'replaced' }],
  ['the plugin was never approved', { approved: false }]
])('requires review when %s', async (_, options) => {
  const { settings, before, grant } = host(options)
  await grant(['project:b'])
  expect(settings.pluginConsents[pluginKey]).toBe(options.approved ? before : undefined)
})

it.each([
  ['a paired desktop', { caller: { kind: 'paired-device', deviceId: 'd' }, clientKind: 'runtime' }],
  ['a phone', { caller: { kind: 'paired-device', deviceId: 'd' }, clientKind: 'mobile' }],
  ['the avatar', { caller: { kind: 'avatar', sessionId: 's' } }],
  ['an unidentified caller', {}],
  ['an agent session', { caller: { kind: 'local-cli' }, orchestrationCaller: {} }],
  [
    'an agent terminal',
    {
      caller: { kind: 'local-cli' },
      orchestrationCompatibilityEvidence: {},
      runtime: { verifiedTerminalAgent: () => ({ agent: 'claude' }) }
    }
  ]
])('refuses grants from %s', async (_, context) => {
  const method = PLUGIN_METHODS.find((entry) => entry.name === 'plugins.grantProjects')
  await expect(
    // SAFETY: the refusal happens before any other context member is read.
    method!.handler({ pluginKey, projectKeys: ['project:a'] }, context as never)
  ).rejects.toThrow('scope_denied')
})

it('refuses grants a paired client slips into a settings update', () => {
  const update = CLIENT_UI_METHODS.find((entry) => entry.name === 'settings.update')
  const params = { pluginProjectGrants: { [pluginKey]: ['project:a'] } }
  expect(update!.params!.safeParse(params).success).toBe(false)
})
