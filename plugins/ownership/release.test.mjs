import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { OWNERSHIP_FIXTURE_MAP } from '@quirky/plugin-sdk/ownership-fixtures'
import { preparePlugin } from '@quirky/plugin-sdk/test'

const { path, hash } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))

test('the packed plugin adopts a map without Workstreams, and starts with everything optional off', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'ownership-release-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const projectKey = 'folder:notes'
  assert.deepEqual(
    manifest.contributes.requests.map(({ pluginKey, version }) => `${pluginKey}@${version}`),
    [...Array.from({ length: 5 }, () => 'quirky.workstreams@2'), 'quirky.code-intelligence@1']
  )
  assert.deepEqual(manifest.capabilities.map(({ kind }) => kind).toSorted(), [
    'agentUsage:read',
    'executionSnapshots:run',
    'jobs:own',
    'panel:invoke',
    'profile:own',
    'projects:read',
    'requests:send',
    'requests:verify',
    'sessions:manage',
    'toolSource:read',
    'workspaces:manage'
  ])

  const context = {
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        projects: [],
        repos: [],
        groups: [],
        folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
        worktrees: [],
        detached: []
      })
    },
    profile: { directory: async () => ({ path: profile, generation: hash }) },
    workspaces: {
      readFile: async () => ({ found: true, content: JSON.stringify(OWNERSHIP_FIXTURE_MAP) })
    },
    sessions: { agents: async () => ({ agents: [] }) },
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] }
  }
  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  const invoke = await preparePlugin(plugin, [
    ...manifest.contributes.commands.map(({ id }) => id),
    ...manifest.contributes.provides.map(({ handler }) => handler)
  ])
  const { tools } = await invoke('tools.dispatch', context, { method: 'list', projectKey })
  assert.ok(tools.some(({ name }) => name === 'ownership_check'))
  const proposed = await invoke('tools.dispatch', context, {
    method: 'call',
    projectKey,
    name: 'ownership_map_propose',
    input: { path: 'ownership-map.json', workspaceId: projectKey }
  })
  assert.equal(proposed.ok, true)

  const read = () => invoke('panel.read', context, { projectKey })
  const [map] = (await read()).maps
  const accepted = await invoke('panel.action', context, {
    projectKey,
    change: { action: 'map.accept', memberKey: map.memberKey, digest: map.digest }
  })
  assert.equal(accepted.ok, true)
  const panel = await read()
  assert.equal(panel.settings.automaticConsultation, false)
  assert.ok(panel.settings.domains.length > 0)
  assert.ok(panel.settings.domains.every(({ enforced, owner }) => !enforced && owner === null))
  assert.ok(readdirSync(profile).every((file) => file.startsWith('ownership.db')))
  await assert.rejects(
    invoke('panel.read', context, { projectKey: 'project:other' }),
    /scope_denied/
  )
})
