// Run by the standalone kit workflow on a slice of the Quirky repository, without a user profile.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const [reportPath, repository = process.env.GITHUB_WORKSPACE] = process.argv.slice(2)
if (!repository) {
  throw new Error('Usage: node index-benchmark.mjs <report.json> <repository>')
}

/** Main process code with everything it imports from `src/shared`, and the settings above both. */
const FOLDERS = ['src/main/plugins', 'src/shared', 'src/packages']
const EDITED = 'src/shared/plugins/source-snapshots.ts'
const request = {
  projectKey: 'project:p1',
  workspaceId: 'worktree:w1',
  tree: 'working',
  overlays: []
}
const scratch = mkdtempSync(join(tmpdir(), 'code-intelligence-benchmark-'))

function sliceFiles() {
  const settings = ['', 'config'].flatMap((folder) =>
    readdirSync(join(repository, folder))
      .filter((name) => /^(tsconfig.*|package)\.json$/.test(name))
      .map((name) => join(folder, name))
  )
  const sources = FOLDERS.flatMap((folder) =>
    readdirSync(join(repository, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.parentPath.includes('node_modules'))
      .map((entry) => relative(repository, join(entry.parentPath, entry.name)))
  )
  return Object.fromEntries(
    [...settings, ...sources].map((path) => [path, readFileSync(join(repository, path), 'utf8')])
  )
}

async function loadIndex() {
  const outfile = join(scratch, 'index.mjs')
  await build({
    stdin: {
      contents: `
        export { sourceHost } from './src/fixtures/source-host'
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

async function measure() {
  const { sourceHost, RefreshSessions, openIndexDb, IndexStore } = await loadIndex()
  const files = sliceFiles()
  const host = sourceHost(files)
  const { disk } = host.state
  const baselineRss = process.memoryUsage().rss
  const open = (name, quota) => {
    const directory = join(scratch, name)
    const store = new IndexStore(openIndexDb(directory), quota)
    return { directory, store, sessions: new RefreshSessions(store) }
  }
  let operations = 0
  const refresh = async ({ directory, sessions }) => {
    const operationId = `benchmark-${++operations}`
    const started = performance.now()
    let commands = 0
    let result
    do {
      commands += 1
      result = await sessions.advance(host.context(directory), request, operationId)
    } while (result.status === 'building')
    return { result, commands, ms: Math.round(performance.now() - started) }
  }
  const ready = async (index) => {
    const { result, commands, ms } = await refresh(index)
    assert.equal(result.status, 'ready', JSON.stringify(result))
    const { generation, stats } = result
    return { generation, measured: { ms, commands, ...stats } }
  }

  const warm = open('warm')
  const cold = await ready(warm)
  const coldPeakRss = process.resourceUsage().maxRSS * 1024
  const bytesCached = warm.store.usedBytes()
  const { coverage, semantics } = cold.generation
  assert.equal(semantics, 'syntax')

  const steps = { unchanged: (await ready(warm)).measured }
  assert.equal(steps.unchanged.filesParsed, 0)
  const original = disk.get(EDITED)
  const edits = {
    privateEdit: () => disk.set(EDITED, `${original}\nfunction benchmarkOnly() {}\n`),
    newExport: () => disk.set(EDITED, `${original}\nexport function benchmark(value: number) {}\n`),
    changedSignature: () =>
      disk.set(EDITED, `${original}\nexport function benchmark(value: string) {}\n`),
    renamedFile: () => {
      disk.set(EDITED.replace('.ts', '-renamed.ts'), disk.get(EDITED))
      disk.delete(EDITED)
    },
    configuration: () => disk.set('src/tsconfig.json', '{ "compilerOptions": { "baseUrl": "." } }')
  }
  let last
  for (const [name, edit] of Object.entries(edits)) {
    edit()
    last = await ready(warm)
    steps[name] = last.measured
  }
  assert.equal(steps.privateEdit.filesParsed, 1)
  assert.equal(steps.privateEdit.modulesLinked, 1)
  assert.equal(steps.changedSignature.filesParsed, 1)
  assert.ok(steps.changedSignature.modulesLinked > 1)
  assert.equal(steps.renamedFile.filesParsed, 0)
  assert.equal(steps.configuration.filesParsed, 0)

  const clean = open('clean')
  const rebuilt = await ready(clean)
  assert.equal(last.generation.id, rebuilt.generation.id)
  assert.equal(last.generation.contentDigest, rebuilt.generation.contentDigest)

  const quota = Math.floor(bytesCached / 4)
  const small = open('small', quota)
  const refused = await refresh(small)
  assert.deepEqual(refused.result, { status: 'unavailable', reason: 'quota_exceeded' })
  assert.ok(small.store.usedBytes() <= quota)
  assert.equal(small.store.generation('local', request.projectKey, rebuilt.generation.id), null)
  assert.equal(host.state.pinned.size, 0)

  const databaseBytes = statSync(join(warm.directory, 'code-intelligence.db')).size
  for (const { store } of [warm, clean, small]) {
    store.close()
  }
  return {
    node: process.version,
    source: { folders: FOLDERS, files: coverage.source.files, bytes: coverage.source.bytes },
    modules: coverage.modules,
    calls: coverage.calls,
    semantics,
    cold: cold.measured,
    ...steps,
    cleanRebuildMatches: true,
    memory: { baselineRss, coldPeakRss, peakRss: process.resourceUsage().maxRSS * 1024 },
    cache: { bytesCached, databaseBytes },
    quotaExhaustion: { quota, ms: refused.ms, reason: refused.result.reason }
  }
}

try {
  const report = JSON.stringify(await measure(), null, 2)
  console.log(report)
  if (reportPath) {
    writeFileSync(reportPath, `${report}\n`, { flag: 'wx' })
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
