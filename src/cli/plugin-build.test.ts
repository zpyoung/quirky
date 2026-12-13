import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcess } from '@quirky/process-host'
import { expect, it } from 'vitest'
import { buildPlugin, createPlugin } from './plugin-build'
import { readPluginReady } from '../main/plugins/plugin-dev-build'
import { inspectPluginInstallTree } from '../main/plugins/plugin-install-staging'

async function authorProject(base: string, id: string) {
  const root = await createPlugin(base, id, 'lab')
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules', 'esbuild'), join(modules, 'esbuild'), 'dir')
  return root
}

it('packs Follow-ups and replays events using only its own SDK', async () => {
  const base = await mkdtemp(join(tmpdir(), 'quirky-follow-ups-'))
  try {
    const root = await authorProject(base, 'follow-ups')
    await cp(resolve('examples', 'plugins', 'follow-ups'), root, { recursive: true })
    const result = await buildPlugin(root, '2026.1212.0')
    expect((await readdir(result.path)).sort()).toEqual([
      'queue.html',
      'quirky-plugin.json',
      'worker.mjs'
    ])
    const suite = await runProcess({
      program: process.execPath,
      args: ['--test', 'test.mjs'],
      cwd: root,
      timeoutMs: 15000
    })
    expect(suite.code, suite.stderr + suite.stdout).toBe(0)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
it('packs Run History with only the public SDK and forwards invalidations without run data', async () => {
  const base = await mkdtemp(join(tmpdir(), 'quirky-history-'))
  try {
    const root = await authorProject(base, 'run-history')
    await cp(resolve('examples', 'plugins', 'run-history'), root, { recursive: true })
    const result = await buildPlugin(root, '2026.1212.0')
    expect((await readdir(result.path)).sort()).toEqual([
      'history.html',
      'quirky-plugin.json',
      'worker.mjs'
    ])
    const { preparePlugin } = await import(pathToFileURL(join(root, 'sdk', 'test.js')).href)
    const plugin = await import(pathToFileURL(join(result.path, 'worker.mjs')).href)
    const invoke = await preparePlugin(
      plugin.default,
      ['history.list', 'history.get', 'history.filter', 'history.save'],
      ['pipeline.run.changed']
    )
    const requests: unknown[] = []
    const context = { pipelines: { runs: { list: (input: unknown) => requests.push(input) } } }
    await invoke('history.list', context, { projectId: 'other', cursor: 'next' })
    expect(requests).toEqual([{ limit: 25, cursor: 'next' }])
    const pushes: unknown[] = []
    await invoke.emit(
      'pipeline.run.changed',
      { panels: { publish: (...args: unknown[]) => pushes.push(args) } },
      { runId: 'r1', revision: '2' }
    )
    expect(pushes).toEqual([['history.invalidated', { runId: 'r1' }]])
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

it('builds a standalone scaffold and leaves its last complete marker intact after an error', async () => {
  const base = await mkdtemp(join(tmpdir(), 'quirky-author-'))
  const hostVersion = '2026.1212.0'
  try {
    const root = await authorProject(base, 'example')
    const result = await buildPlugin(root, hostVersion)
    expect((await readdir(result.path)).sort()).toEqual([
      'home.html',
      'quirky-plugin.json',
      'worker.mjs'
    ])
    expect(await inspectPluginInstallTree({ rootDir: result.path, hostVersion })).toMatchObject({
      ok: true,
      contentHash: result.hash,
      pluginKey: 'lab.example'
    })
    const { preparePlugin } = await import(pathToFileURL(join(root, 'sdk', 'test.js')).href)
    const plugin = await import(pathToFileURL(join(result.path, 'worker.mjs')).href)
    const invoke = await preparePlugin(plugin.default, ['hello'])
    expect(await invoke('hello', {})).toBe('Hello from lab.example')
    const worker = join(root, 'src', 'worker.ts')
    await writeFile(worker, 'export default {')
    await expect(buildPlugin(root, hostVersion)).rejects.toThrow()
    expect(await readPluginReady(root)).toMatchObject({ hash: result.hash })
    expect(await readFile(join(result.path, 'worker.mjs'), 'utf8')).toContain(
      'Hello from lab.example'
    )
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
