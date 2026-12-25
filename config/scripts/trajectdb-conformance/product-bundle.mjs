// Bundles the real store owner, SDK fixtures and chat journal, so this runs without an app build.
import { createRequire } from 'node:module'
import path from 'node:path'
import { build } from 'esbuild'

const ROOT = path.resolve(import.meta.dirname, '../../..')

const EXPORTS = {
  'src/main/trajectory-store/trajectory-store-owner.ts': 'createTrajectoryStoreOwner',
  'src/main/trajectory-store/trajectory-store-settings.ts': 'apiKeyFile, ensureApiKey',
  'src/main/trajectory-store/trajectdb-client.ts': 'createTrajectdbClient',
  'src/main/trajectory-store/trajectory-event-rows.ts': 'ingestPayload',
  'src/packages/plugin-sdk/trajectory.js': 'projectTrajectory',
  'src/packages/plugin-sdk/trajectory-fixtures.js': 'TRAJECTORY_SCENARIOS',
  'src/main/native-chat/agent-session-journal/journal-host-database.ts':
    'JournalHostDatabase, journalDatabasePath',
  'src/main/native-chat/agent-session-journal/journal-row-table.ts':
    'insertJournalRow, iterateJournalEpochRows, publishJournalSessionEpoch',
  'src/shared/agent-session-journal-types.ts': 'AGENT_SESSION_JOURNAL_SCHEMA_VERSION'
}
const ENTRY = Object.entries(EXPORTS)
  .map(([file, names]) => `export { ${names} } from './${file}'`)
  .join('\n')

const OPTIONS = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  conditions: ['quirky-source'],
  absWorkingDir: ROOT,
  logLevel: 'error'
}

export async function bundleProduct(directory) {
  const outfile = path.join(directory, 'product.cjs')
  await build({ ...OPTIONS, stdin: { contents: ENTRY, resolveDir: ROOT, loader: 'ts' }, outfile })
  return outfile
}

export const loadProduct = (file) => createRequire(import.meta.url)(file)

const viteQueries = {
  name: 'vite-queries',
  setup: ({ onResolve }) =>
    onResolve({ filter: /\?/ }, ({ path: id }) => ({ path: id, external: true }))
}

/** Imports of the store from outside it, over everything the main process and the server load. */
export async function findStoreImporters() {
  const { metafile } = await build({
    ...OPTIONS,
    entryPoints: ['src/main/index.ts', 'src/main/quirkyd/quirkyd-entry.ts'],
    outdir: path.join(ROOT, 'out/unused'),
    packages: 'external',
    plugins: [viteQueries],
    loader: { '.node': 'empty' },
    metafile: true,
    write: false
  })
  const store = 'src/main/trajectory-store/'
  return Object.entries(metafile.inputs)
    .filter(([file]) => !file.startsWith(store))
    .flatMap(([file, { imports }]) =>
      imports
        .filter((entry) => entry.path.startsWith(store))
        .map((entry) => `${file} -> ${entry.path.slice(store.length)}`)
    )
    .sort()
}
