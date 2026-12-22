import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { bootstrapBundledPlugins } from '../../src/main/plugins/plugin-bundled-bootstrap.ts'
import { hashPluginTree } from '../../src/main/plugins/plugin-content-hash.ts'
import { unpackQuirkydBundledPlugins } from '../../src/main/quirkyd/quirkyd-bundled-plugins.ts'
import { QUIRKYD_BUNDLED_PLUGINS_FILENAME } from '../../src/shared/quirkyd-artifacts.ts'
import { stageQuirkydBundledPlugins } from './quirkyd-bundled-plugins.mjs'

function write(path, contents) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, contents)
}

async function writeBuiltPlugin(launchRoot, id) {
  const pluginKey = `quirky.${id}`
  const directory = join(launchRoot, pluginKey)
  write(
    join(directory, 'quirky-plugin.json'),
    JSON.stringify({
      pluginApi: 1,
      manifestVersion: 1,
      id,
      publisher: 'quirky',
      version: '1.0.0',
      name: id,
      engines: { quirky: '>=2.0.0' },
      main: 'out/worker.js',
      capabilities: [],
      contributes: { commands: [] }
    })
  )
  write(join(directory, 'out', 'worker.js'), 'export {}')
  const tree = await hashPluginTree(directory)
  return { pluginKey, path: pluginKey, contentHash: tree.hash }
}

it('packs only the server plugins, and the pack installs as built', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quirkyd-bundled-plugins-'))
  try {
    const launchRoot = join(root, 'out', 'plugins', 'launch')
    write(join(root, 'package.json'), JSON.stringify({ version: '2.0.0' }))
    const plugins = [
      await writeBuiltPlugin(launchRoot, 'issues'),
      await writeBuiltPlugin(launchRoot, 'pipelines')
    ]
    write(join(launchRoot, 'bundled-plugins.json'), JSON.stringify({ version: 1, plugins }))
    const outputDir = join(root, 'server')
    mkdirSync(outputDir)

    await stageQuirkydBundledPlugins(root, outputDir)

    const unpacked = join(root, 'unpacked')
    await unpackQuirkydBundledPlugins(join(outputDir, QUIRKYD_BUNDLED_PLUGINS_FILENAME), unpacked)
    expect(readFileSync(join(unpacked, 'quirky.issues', 'out', 'worker.js'), 'utf8')).toBe(
      'export {}'
    )
    await expect(
      bootstrapBundledPlugins({
        root: unpacked,
        userDataPath: join(root, 'profile'),
        hostVersion: '2.0.0'
      })
    ).resolves.toEqual({ installed: ['quirky.issues'], unchanged: [], errors: [] })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
