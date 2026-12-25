import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { parsePluginManifest, satisfiesQuirkyEngineRange } from '@quirky/plugin-sdk/manifest'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { SAMPLE_WORKSPACE } from './src/fixtures/sample-workspace.ts'
import { sourceHost } from './src/fixtures/source-host.ts'

const { path } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))
const commands = [
  ...manifest.contributes.commands.map(({ id }) => id),
  ...manifest.contributes.provides.map(({ handler }) => handler)
]

test('the packed plugin keeps its index across a restart and removes it with the grant', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-release-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  t.after(() => plugin.dispose())
  const host = sourceHost(SAMPLE_WORKSPACE)
  const { projectKey, workspaceId } = host
  let invoke = await preparePlugin(plugin, commands)
  const tool = (name, input) =>
    invoke('index.tools', host.context(directory), { method: 'call', projectKey, name, input })

  const catalog = await invoke('index.tools', host.context(directory), {
    method: 'list',
    projectKey
  })
  assert.equal(catalog.skill.name, 'code-intelligence')
  assert.ok(catalog.tools.every(({ inputSchema }) => inputSchema.type === 'object'))

  const first = await tool('refresh_index', { operationId: 'release-1', workspaceId })
  assert.equal(first.value.status, 'ready')
  assert.equal(first.value.stats.filesParsed, 6)
  const generationId = first.value.generation.id

  const beforeRestart = invoke
  await plugin.dispose()
  invoke = await preparePlugin(plugin, commands)
  await assert.rejects(
    beforeRestart('index.tools', host.context(directory), {
      method: 'call',
      projectKey,
      name: 'index_status',
      input: { workspaceId }
    }),
    /stale_generation/
  )
  assert.equal((await tool('index_status', { workspaceId })).value.status, 'current')
  const { value } = await tool('read_module', {
    generationId,
    path: 'src/main.ts',
    section: 'calls'
  })
  assert.equal(value.items[0].target.path, 'src/store.ts')

  const question = { index: { generationId }, start: { path: 'src/store.ts', symbol: 'load' } }
  const impact = await tool('change_impact', question)
  assert.equal(impact.value.evidence.callers, 'production')
  assert.deepEqual(
    await invoke('flow.impact', host.context(directory, 'desktop'), question),
    impact.value
  )

  host.state.disk.set('src/format.ts', 'export const format = (value: string) => value\n')
  assert.equal((await tool('index_status', { workspaceId })).value.status, 'outdated')
  const next = await tool('refresh_index', { operationId: 'release-2', workspaceId })
  assert.equal(next.value.stats.filesParsed, 1)
  assert.equal(host.state.pinned.size, 0)

  // The compressed shards have to be opened before a search for source text means anything.
  const db = new DatabaseSync(join(directory, 'code-intelligence.db'), { readOnly: true })
  t.after(() => db.close())
  const stored = db
    .prepare('SELECT outline, body, contract FROM shards')
    .all()
    .flatMap(({ outline, body, contract }) => [
      outline,
      inflateRawSync(body).toString(),
      ...(contract ? [inflateRawSync(contract).toString()] : [])
    ])
  assert.ok(stored.some((text) => text.includes('readFile')))
  assert.ok(stored.every((text) => !text.includes('private-literal')))

  host.state.granted = false
  await invoke('index.sweep', host.context(directory, 'job'), {
    job: { jobId: 'sweep', checkpoint: null },
    lease: { jobId: 'sweep', token: 'lease' }
  })
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM shards').get().total, 0)
  const [requeued] = host.state.requeued
  assert.equal(requeued.status, 'queued')
  assert.ok(requeued.dueAt > Date.now())
})

test('a host without the needed contracts refuses the plugin before running it', () => {
  assert.equal(parsePluginManifest(manifest).ok, true)
  for (const contract of Object.keys(manifest.requires)) {
    const newer = { ...manifest.requires, [contract]: manifest.requires[contract] + 1 }
    assert.equal(parsePluginManifest({ ...manifest, requires: newer }).ok, false, contract)
  }
  // The last release before API 2 plugins.
  assert.equal(satisfiesQuirkyEngineRange('2026.1212.0', manifest.engines.quirky), false)
})
