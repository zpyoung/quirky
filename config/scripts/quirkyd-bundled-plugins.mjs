import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { QUIRKYD_BUNDLED_PLUGINS_FILENAME } from '../../src/shared/quirkyd-artifacts.ts'
import { buildCli } from './build-cli.mjs'
import { buildPluginSdk } from './build-plugin-sdk.mjs'

// The only bundled plugin a server installs: it replaces a feature the server used to have built in.
const SERVER_PLUGIN_KEYS = ['quirky.issues']

/** The built bundled plugins of this release, or null when they are absent or from another version. */
function readBuiltIndex(launchRoot, version) {
  const indexPath = join(launchRoot, 'bundled-plugins.json')
  if (!existsSync(indexPath)) {
    return null
  }
  const index = JSON.parse(readFileSync(indexPath, 'utf8'))
  const plugins = index.plugins.filter((plugin) => SERVER_PLUGIN_KEYS.includes(plugin.pluginKey))
  const current = plugins.every((plugin) => {
    const manifest = JSON.parse(
      readFileSync(join(launchRoot, plugin.path, 'quirky-plugin.json'), 'utf8')
    )
    return manifest.engines.quirky === `>=${version}`
  })
  return current && plugins.length === SERVER_PLUGIN_KEYS.length ? { ...index, plugins } : null
}

function listFiles(root, directory) {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`
    return entry.isDirectory() ? listFiles(root, path) : [path]
  })
}

export function packQuirkydBundledPlugins(launchRoot, index, outputDir) {
  const paths = index.plugins.flatMap((plugin) => listFiles(launchRoot, plugin.path)).sort()
  const files = [
    {
      path: 'bundled-plugins.json',
      base64: Buffer.from(`${JSON.stringify(index, null, 2)}\n`).toString('base64')
    },
    ...paths.map((path) => ({
      path,
      base64: readFileSync(join(launchRoot, path)).toString('base64')
    }))
  ]
  writeFileSync(
    join(outputDir, QUIRKYD_BUNDLED_PLUGINS_FILENAME),
    `${JSON.stringify({ version: 1, files })}\n`
  )
}

/** Packs the server's bundled plugins into an quirkyd package, building them first if needed. */
export async function stageQuirkydBundledPlugins(root, outputDir) {
  const launchRoot = join(root, 'out', 'plugins', 'launch')
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  let index = readBuiltIndex(launchRoot, version)
  if (!index) {
    // Plugins are built by the compiled CLI. Emit it unchecked: musl hosts have no pinned Bun to check it.
    await buildCli({ root, compiler: 'tsrs', check: async () => [] })
    await buildPluginSdk()
    const result = await runProcess({
      program: process.execPath,
      args: [join(root, 'config/scripts/build-bundled-plugins.mjs')],
      cwd: root,
      stdio: 'inherit',
      timeoutMs: null
    })
    index = result.code === 0 ? readBuiltIndex(launchRoot, version) : null
  }
  if (!index) {
    throw new Error('[build-quirkyd] the bundled plugins are missing; run `pnpm build:cli`')
  }
  packQuirkydBundledPlugins(launchRoot, index, outputDir)
}
