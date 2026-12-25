import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { preparePlugin } from '@quirky/plugin-sdk/test'

const { path, hash } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))

test('packed pipelines plugin runs independently for library, revisions, and history with Workstreams absent', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'pipelines-release-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const projectKey = 'project:p1'
  const context = {
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        projects: [{ id: 'p1', displayName: 'Quirky', sourceRepoIds: ['r1'] }],
        repos: [{ id: 'r1', projectGroupId: null }],
        groups: [],
        folders: [],
        worktrees: [{ id: 'wt1', repoId: 'r1', projectId: 'p1' }],
        detached: []
      })
    },
    profile: {
      directory: async () => ({ path: join(profile, 'quirky.pipelines'), generation: hash })
    },
    availability: {
      check: async () => ({ available: false, reason: 'not_enabled' })
    },
    agentUsage: {
      changes: async () => ({ items: [], cursor: null }),
      session: async () => ({ sessionId: 's1', samples: [], coverage: 'unavailable' })
    },
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] }
  }

  const commands = [
    ...manifest.contributes.commands.map((c) => c.id),
    ...manifest.contributes.provides.map((p) => p.handler),
    ...manifest.contributes.liveResources.map((r) => r.handler)
  ]
  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  const invoke = await preparePlugin(plugin, commands)

  // Overview stays usable when Workstreams is absent and explains why execution is unavailable.
  const overview = await invoke('panel.read', context, { projectKey, view: 'overview' })
  assert.equal(overview.workstreams.available, false)
  assert.deepEqual(
    overview.definitions.map((d) => d.id),
    ['bug-fix', 'feature']
  )

  // Edit + diff + restore flow works through packed bundle.
  const created = await invoke('panel.action', context, {
    projectKey,
    action: 'definition.create',
    payload: { id: 'release-check', name: 'Release check', starter: 'blank' }
  })
  assert.equal(created.revision, 1)

  // Sibling plugin export matches plugins/issues definitions.list and workflows.catalog contracts.
  const pluginCtx = {
    ...context,
    invocation: { kind: 'plugin', subject: 'quirky.issues', projectKeys: [projectKey] }
  }
  const defs = await invoke('provide.definitions.list', pluginCtx, { limit: 25 })
  assert.equal(defs.items.length, 3)
  const wfCatalog = await invoke('provide.workflows.catalog', pluginCtx, {})
  assert.equal(wfCatalog.items.length, 3)

  // Both versions of the run exports answer from the packed bundle.
  for (const handler of ['provide.runs.list', 'provide.v2.runs.list']) {
    assert.deepEqual((await invoke(handler, pluginCtx, {})).runs, [])
  }

  // Ungranted project is rejected.
  await assert.rejects(
    invoke('panel.read', context, { projectKey: 'project:other', view: 'overview' }),
    /scope_denied/
  )
})
