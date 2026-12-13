import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { buildPlugin, createPlugin } from './plugin-build'
import { readPluginReady } from '../main/plugins/plugin-dev-build'
import { inspectPluginInstallTree } from '../main/plugins/plugin-install-staging'

it('builds a standalone scaffold and leaves its last complete marker intact after an error', async () => {
  const base = await mkdtemp(join(tmpdir(), 'quirky-author-'))
  const hostVersion = '2026.1212.0'
  try {
    const root = await createPlugin(base, 'example', 'lab')
    const modules = join(root, 'node_modules')
    await mkdir(join(modules, '@quirky'), { recursive: true })
    await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
    await symlink(resolve('node_modules', 'esbuild'), join(modules, 'esbuild'), 'dir')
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
