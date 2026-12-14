import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { preparePlugin } from '@quirky/plugin-sdk/test'

const { path, hash } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))

test('packed setup and worker run independently across invocations and reloads', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'tracker-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const project = 'project:p1'
  const target = { project }
  const context = {
    projects: {
      catalog: async () => ({
        approved: [project],
        projects: [{ id: 'p1', displayName: 'Quirky', sourceRepoIds: ['repo'] }],
        worktrees: [],
        repos: [],
        folders: [],
        groups: [],
        detached: []
      })
    },
    profile: {
      directory: async () => ({
        path: join(profile, 'plugin-data', 'quirky.issues'),
        generation: hash
      })
    },
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [project] }
  }
  const url = pathToFileURL(join(path, manifest.main))
  const commands = manifest.contributes.commands.map((c) => c.id)
  const { default: plugin } = await import(url.href)
  const invoke = await preparePlugin(plugin, commands)
  await assert.rejects(invoke('list', context, { target }), /setup required/)
  const report = JSON.parse(
    execFileSync(process.execPath, [join(path, manifest.profileSetup), profile, 'empty'], {
      encoding: 'utf8'
    })
  )
  assert.equal(report.migration, 'empty')
  await assert.rejects(
    invoke(
      'list',
      { ...context, invocation: undefined },
      { target, invocation: context.invocation }
    ),
    /scope_denied/
  )
  await assert.rejects(
    invoke(
      'list',
      { ...context, invocation: { ...context.invocation, projectKeys: ['project:unknown'] } },
      { target }
    ),
    /scope_denied/
  )
  const filed = await invoke('create', context, {
    target,
    kind: 'bug',
    title: 'Close the stale tab',
    status: 'todo'
  })
  assert.equal(filed.value.issue.id, 'QRK-1')
  const claims = await Promise.all([
    invoke('claim', context, { target }),
    invoke('claim', context, { target })
  ])
  assert.equal(claims.filter((result) => result.value.issue).length, 1)
  const agent = { ...context, invocation: { ...context.invocation, kind: 'local-cli' } }
  const result = await invoke('create', agent, {
    target,
    kind: 'idea',
    title: 'Remember the search query',
    actor: { kind: 'human' }
  })
  assert.equal(result.value.issue.filedBy.kind, 'unknown-agent')
  const ref = { target, id: 'QRK-1' }
  await invoke('comment', agent, { ...ref, body: 'Investigating' })
  plugin.dispose()
  await assert.rejects(invoke('show', context, ref), /scope_denied/)
  const { default: reloaded } = await import(`${url.href}?generation=next`)
  const next = await preparePlugin(reloaded, commands)
  const detail = await next('show', context, ref)
  assert.equal(detail.value.activity.at(-1).body, 'Investigating')
  assert.equal(detail.value.issue.status, 'in_progress')
  assert.equal(
    (await next('show', context, { target: { project: 'project:other' }, id: 'QRK-1' })).code,
    'not_found'
  )
})
