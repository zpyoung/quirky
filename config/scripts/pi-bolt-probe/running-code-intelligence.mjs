import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { WORKSPACE_IDS } from './harness-bridge-host.mjs'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const PLUGIN_KEY = 'quirky.code-intelligence'
const HOST_VERSION = '2026.1.0'

/** How the plugin names the workspace of a chat, and the grant that covers it. */
export const PLUGIN_WORKSPACES = {
  folder: { id: WORKSPACE_IDS.folder, grant: WORKSPACE_IDS.folder, kind: 'folder' },
  'git-worktree': {
    id: `worktree:${WORKSPACE_IDS['git-worktree']}`,
    grant: 'project:project-1',
    kind: 'git'
  }
}

/** The plugin with its locked dependencies, packed in `folder` as `quirky plugin pack` does. */
export async function packCodeIntelligence({ packPlugin }, folder) {
  const project = path.join(folder, 'code-intelligence')
  cpSync(path.join(ROOT, 'plugins/code-intelligence'), project, {
    recursive: true,
    filter: (file) => !['node_modules', 'sdk', '.quirky'].includes(path.basename(file))
  })
  cpSync(path.join(ROOT, 'src/packages/plugin-sdk'), path.join(project, 'sdk'), { recursive: true })
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--silent'], {
    cwd: project,
    stdio: ['ignore', 'ignore', 'inherit']
  })
  return (await packPlugin(project, HOST_VERSION)).path
}

/**
 * Runs the packed plugin in the app's own plugin service: installed, approved, in its real worker
 * process, over real source snapshots. The catalog of projects and where each workspace is are given.
 */
export async function withCodeIntelligence(host, release, run, { languageServers } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'quirky-code-intelligence-'))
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
  const installed = await host.installPluginFromLocalPath({
    pluginsDir: path.join(root, 'plugins'),
    sourcePath: release,
    hostVersion: HOST_VERSION
  })
  assert.ok(installed.ok, installed.error)
  let grants = Object.values(PLUGIN_WORKSPACES).map(({ grant }) => grant)
  const consents = {}
  const places = new Map()
  const service = new host.PluginService({
    userDataPath: root,
    hostVersion: HOST_VERSION,
    hostEntryPath,
    projectGrants: () => ({ [PLUGIN_KEY]: grants }),
    projectCatalog: async () => ({
      projects: [{ id: 'project-1', displayName: 'One', sourceRepoIds: ['repo-1'] }],
      folders: [{ id: 'folder-1', name: 'Folder', projectGroupId: null }],
      repos: [{ id: 'repo-1', projectGroupId: null }],
      groups: [],
      worktrees: [{ id: WORKSPACE_IDS['git-worktree'], repoId: 'repo-1', projectId: 'project-1' }]
    }),
    sourceSnapshots: { resolveWorkspace: async (id) => places.get(id) ?? null },
    ...(languageServers ? { languageServers } : {}),
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: () => consents,
    getDevPluginPaths: () => [],
    resolveLoginShellEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: root })
  })
  service.setRuntimeDelegate({})
  // As the owner's own change of grants does: what was reviewed carries over to the new grants.
  const setGrants = async (keys) => {
    grants = keys
    await service.refresh()
    const plugin = service.findValidPlugin(PLUGIN_KEY)
    if (plugin) {
      consents[PLUGIN_KEY] = plugin.consentFingerprint
      await service.reconcileActivationState()
    }
    return plugin
  }
  try {
    await service.initialize()
    assert.ok(await setGrants(grants), 'the installed plugin was not found')
    await run({
      service,
      setGrants,
      place: (kind, folder, { remote = false } = {}) => {
        const { id, kind: placed } = PLUGIN_WORKSPACES[kind]
        places.set(id, { kind: placed, path: folder, remote })
      },
      /** What a person's window or CLI asks through the API that every client shares. */
      readShared: (name, projectKey, input) =>
        service.providers.read(
          { pluginKey: PLUGIN_KEY, name, version: 1, projectKey, input },
          { kind: 'local-cli', subject: 'probe' }
        ),
      callTool: (projectKey, name, input) =>
        service.invokeCommand(
          PLUGIN_KEY,
          'index.tools',
          { method: 'call', projectKey, name, input },
          { kind: 'local-cli', subject: 'probe' }
        )
    })
  } finally {
    await service.dispose()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
