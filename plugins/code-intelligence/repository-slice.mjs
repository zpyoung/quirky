import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

/** The files of some folders of the Quirky repository, with the settings above them. */
export function sliceFiles(repository, folders) {
  const settings = ['', 'config'].flatMap((folder) =>
    readdirSync(join(repository, folder))
      .filter((name) => /^(tsconfig.*|package)\.json$/.test(name))
      .map((name) => join(folder, name))
  )
  const sources = folders.flatMap((folder) =>
    readdirSync(join(repository, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.parentPath.includes('node_modules'))
      .map((entry) => relative(repository, join(entry.parentPath, entry.name)))
  )
  return Object.fromEntries(
    [...settings, ...sources].map((path) => [path, readFileSync(join(repository, path), 'utf8')])
  )
}

/** The index built from source, since the release only exports the plugin itself. */
export async function loadIndex(scratch) {
  const outfile = join(scratch, 'index.mjs')
  await build({
    stdin: {
      contents: `
        export { explorerCommands } from './src/explorer/explorer-commands'
        export { cyclicWorkspace } from './src/fixtures/explorer-workspace'
        export { ownerInbox } from './src/fixtures/owner-inbox'
        export { sourceHost } from './src/fixtures/source-host'
        export { runTool } from './src/index-tools'
        export { openMappings } from './src/mapping/mapping-store'
        export { openObservations } from './src/observation/observations'
        export { RefreshSessions } from './src/refresh/refresh-sessions'
        export { openIndexDb } from './src/store/index-db'
        export { IndexStore } from './src/store/index-store'`,
      resolveDir: import.meta.dirname,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile
  })
  return import(pathToFileURL(outfile).href)
}
