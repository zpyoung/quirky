import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { preparePlugin } from '@quirky/plugin-sdk/test'

const { path, hash } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))

test('packed quirky.workstreams bundle prepares cleanly and serves scoped CRUD and providers', async (t) => {
  const commands = [
    ...manifest.contributes.commands.map((c) => c.id),
    ...(manifest.contributes.provides ?? []).map((p) => p.handler)
  ]
  const dir = mkdtempSync(join(tmpdir(), 'ws-release-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mod = await import(pathToFileURL(join(path, manifest.main)).href)
  const invoke = await preparePlugin(mod.default, commands)
  const projectKey = 'project:release-check'
  const ctx = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        projects: [{ id: 'release-check', displayName: 'Release Check', sourceRepoIds: [] }],
        repos: [],
        groups: [],
        folders: [],
        worktrees: [],
        detached: []
      })
    },
    profile: { directory: async () => ({ path: dir, generation: hash }) },
    availability: { check: async () => ({ available: false, reason: 'not_enabled' }) }
  }

  for (const command of ['slot.open', 'slot.workspace']) {
    await t.test(`${command} opens the Workstreams dashboard`, async () => {
      assert.deepEqual(await invoke(command, ctx, {}), { panelId: 'workstreams' })
    })
  }

  const projects = await invoke('panel.projects', ctx, {})
  assert.equal(projects.projects.length, 1)

  const created = await invoke('panel.action', ctx, {
    projectKey,
    action: 'workstream.create',
    payload: { name: 'Release Smoke', goal: 'Verify standalone pack' }
  })
  assert.equal(created.status, 'created')

  const overview = await invoke('panel.read', ctx, { projectKey, view: 'overview' })
  assert.equal(overview.active.length, 1)
  assert.equal(overview.active[0].name, 'Release Smoke')

  // Unapproved project must be denied.
  await assert.rejects(
    invoke('panel.read', ctx, { projectKey: 'project:denied', view: 'overview' }),
    /scope_denied/
  )
})
