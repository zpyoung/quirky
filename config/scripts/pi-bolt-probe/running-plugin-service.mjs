import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { WORKSPACE_IDS } from './harness-bridge-host.mjs'

const ROOT = path.resolve(import.meta.dirname, '../../..')
export const HOST_VERSION = '2026.1.0'

/** How a plugin names the workspace of a chat, and the grant that covers it. */
export const PLUGIN_WORKSPACES = {
  folder: { id: WORKSPACE_IDS.folder, grant: WORKSPACE_IDS.folder, kind: 'folder' },
  'git-worktree': {
    id: `worktree:${WORKSPACE_IDS['git-worktree']}`,
    grant: 'project:project-1',
    kind: 'git'
  }
}

/**
 * Runs packed `releases` in the app's own plugin service: installed, approved, each in its real
 * worker process. The catalog of projects and where each workspace is are given, and `portsOf` adds
 * what else the plugins may use of the host.
 */
export async function withPluginService(host, releases, portsOf, run, { prepare } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'quirky-plugin-service-'))
  const hostEntryPath = path.join(root, 'plugin-host-entry.cjs')
  await build({
    entryPoints: [path.join(ROOT, 'src/main/plugins/plugin-host-entry.ts')],
    outfile: hostEntryPath,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    logLevel: 'error'
  })
  await prepare?.(root)
  const keys = Object.keys(releases)
  for (const sourcePath of Object.values(releases)) {
    const installed = await host.installPluginFromLocalPath({
      pluginsDir: path.join(root, 'plugins'),
      sourcePath,
      hostVersion: HOST_VERSION
    })
    assert.ok(installed.ok, installed.error)
  }
  const grants = Object.fromEntries(
    keys.map((key) => [key, Object.values(PLUGIN_WORKSPACES).map(({ grant }) => grant)])
  )
  const consents = {}
  const places = new Map()
  const worktrees = [
    { id: WORKSPACE_IDS['git-worktree'], repoId: 'repo-1', projectId: 'project-1' }
  ]
  const open = () => {
    const service = new host.PluginService({
      userDataPath: root,
      hostVersion: HOST_VERSION,
      hostEntryPath,
      projectGrants: () => grants,
      projectCatalog: async () => ({
        projects: [{ id: 'project-1', displayName: 'One', sourceRepoIds: ['repo-1'] }],
        folders: [{ id: 'folder-1', name: 'Folder', projectGroupId: null }],
        repos: [{ id: 'repo-1', projectGroupId: null }],
        groups: [],
        worktrees
      }),
      ...portsOf({ root, places }),
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => consents,
      getDevPluginPaths: () => [],
      resolveLoginShellEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: root })
    })
    service.setRuntimeDelegate({})
    return service
  }
  let live = open()
  // Callers keep this one, whichever process of the app is running.
  const service = new Proxy(
    {},
    {
      get: (_target, name) =>
        typeof live[name] === 'function' ? live[name].bind(live) : live[name],
      // A case can put its own function in the place of one.
      set: (_target, name, value) => Reflect.set(live, name, value)
    }
  )
  // As the owner's own change of grants does: what was reviewed carries over to the new grants.
  const setGrants = async (key, scopes) => {
    grants[key] = scopes
    await service.refresh()
    const plugin = service.findValidPlugin(key)
    if (plugin) {
      consents[key] = plugin.consentFingerprint
      await service.reconcileActivationState()
    }
    return plugin
  }
  try {
    await service.initialize()
    for (const key of keys) {
      assert.ok(await setGrants(key, grants[key]), `the installed plugin ${key} was not found`)
    }
    await run({
      service,
      setGrants,
      /** Ends the app's plugin workers and all it kept in memory, and starts it on the same files. */
      async restart() {
        await live.dispose()
        live = open()
        await live.initialize()
      },
      place: (kind, folder, { remote = false } = {}) => {
        const { id, kind: placed } = PLUGIN_WORKSPACES[kind]
        places.set(id, { kind: placed, path: folder, remote })
      },
      /** One more worktree of the same project. */
      addWorktree(id, folder) {
        worktrees.push({ id, repoId: 'repo-1', projectId: 'project-1' })
        places.set(`worktree:${id}`, { kind: 'git', path: folder, remote: false })
      }
    })
  } finally {
    await service.dispose()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
