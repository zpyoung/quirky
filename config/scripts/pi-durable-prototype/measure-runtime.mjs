import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { SHIPPED_WORKER, startWorker } from './worker-process.mjs'

const { values: options } = parseArgs({
  options: { out: { type: 'string' }, samples: { type: 'string', default: '20' } }
})
const PLUGIN = join(import.meta.dirname, '../../../plugins/pi-durable')
/** The shipped worker's own entry before it is bundled. */
const UNBUNDLED_WORKER = join(PLUGIN, 'worker/durable-worker.mjs')
const SAMPLES = Number(options.samples)
const LONG_CHAT_TURNS = 200
const IDLE_WATCH_MS = 3_000
const root = await mkdtemp(join(tmpdir(), 'pi-durable-measure-'))
let sessions = 0
const newDirectory = async () => {
  const directory = join(root, `session-${sessions++}`)
  await mkdir(directory)
  return directory
}

function summarize(values) {
  const sorted = values.toSorted((left, right) => left - right)
  const round = (value) => Math.round(value * 10) / 10
  const at = (share) => round(sorted[Math.ceil(share * sorted.length) - 1])
  return {
    samples: sorted.length,
    median: at(0.5),
    p95: at(0.95),
    min: round(sorted[0]),
    max: at(1)
  }
}

async function measureFiles(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  const files = entries.filter((entry) => entry.isFile())
  const sizes = await Promise.all(
    files.map(async (file) => (await stat(join(file.parentPath, file.name))).size)
  )
  return { files: files.length, bytes: sizes.reduce((sum, size) => sum + size, 0) }
}

async function measurePackage() {
  const lock = JSON.parse(await readFile(join(PLUGIN, 'package-lock.json'), 'utf8'))
  const packages = Object.entries(lock.packages).filter(([path]) => path !== '')
  const modules = join(PLUGIN, 'node_modules')
  const own = ['pi-durable', 'pi-ai', 'pi-schema', 'chord']
  const sizes = await Promise.all(
    own.map((name) => measureFiles(join(modules, '@earendil-works', name)))
  )
  return {
    installedPackages: packages.length,
    withInstallScripts: packages
      .filter(([, entry]) => entry.hasInstallScript)
      .map(([path]) => path.replace('node_modules/', '')),
    installed: await measureFiles(modules),
    byPackage: Object.fromEntries(own.map((name, index) => [name, sizes[index]]))
  }
}

async function bundle(name, input) {
  const { build } = await import('esbuild')
  const outfile = join(root, name)
  const { metafile } = await build({
    ...input,
    outfile,
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'esm',
    metafile: true,
    logLevel: 'error',
    banner: {
      js: "import{createRequire as r}from'node:module';const require=r(import.meta.url);"
    }
  })
  const [output] = Object.values(metafile.outputs)
  const imports = [...new Set(output.imports.map(({ path }) => path))].toSorted()
  return { outfile, size: { bytes: (await stat(outfile)).size, imports } }
}

/** The file the plugin ships, as its own build recorded it. */
async function measureShippedWorker() {
  const record = JSON.parse(await readFile(join(PLUGIN, 'bin/bundle-record.json'), 'utf8'))
  return { bytes: (await stat(SHIPPED_WORKER)).size, importsOutsideNode: record.importsOutsideNode }
}

/** The same library with every model provider client it ships, which a real agent needs. */
const bundleWithProviders = () =>
  bundle('providers-bundle.mjs', {
    stdin: {
      contents:
        "export * from '@earendil-works/pi-durable'; export * as providers from '@earendil-works/pi-ai/compat'",
      resolveDir: PLUGIN
    }
  })

async function timeStart(directory, entry) {
  const startedAt = performance.now()
  const worker = startWorker(directory, { guarded: true }, entry)
  const { type, error } = await worker.started()
  if (type !== 'ready') {
    throw new Error(`The worker did not start: ${error?.message}`)
  }
  return { worker, ms: performance.now() - startedAt }
}

async function sample(measure) {
  const values = []
  for (let index = 0; index < SAMPLES; index += 1) {
    values.push(await measure())
  }
  return summarize(values)
}

async function coldStart(entry) {
  const { worker, ms } = await timeStart(await newDirectory(), entry)
  await worker.kill()
  return ms
}

const isParked = (state) =>
  state.live.some((task) => task.tool === 'run_ci' && task.state === 'sleeping')

/** Leaves one killed session behind: `turns` finished turns, then one parked on CI. */
async function killedSession(turns) {
  const directory = await newDirectory()
  const { worker } = await timeStart(directory)
  for (let turn = 0; turn < turns; turn += 1) {
    await worker.request('submit', { requestId: `turn-${turn}`, text: `Message ${turn}` })
    await worker.until((state) => state.live.length === 0, 'the turn to end')
  }
  await worker.request('submit', { requestId: 'parked', text: 'plan: ci:main' })
  const { userTexts } = await worker.until(isParked, 'the CI wait')
  if (userTexts.length !== turns + 1) {
    throw new Error(`Expected ${turns + 1} saved messages, found ${userTexts.length}`)
  }
  await worker.kill()
  return directory
}

async function databaseBytes(directory) {
  const names = (await readdir(directory)).filter((name) => name.startsWith('session.sqlite'))
  const sizes = await Promise.all(
    names.map(async (name) => (await stat(join(directory, name))).size)
  )
  return sizes.reduce((sum, size) => sum + size, 0)
}

/** From starting a new process to the parked work being resumed and read back. */
async function recover(directory) {
  const startedAt = performance.now()
  const { worker } = await timeStart(directory)
  await worker.request('resume')
  await worker.until(isParked, 'the CI wait to come back')
  const ms = performance.now() - startedAt
  await worker.kill()
  return ms
}

async function measureLoad(directory) {
  const { worker } = await timeStart(directory)
  await worker.request('resume')
  await worker.until(isParked, 'the CI wait to come back')
  const before = (await worker.request('usage')).result
  await new Promise((resolve) => setTimeout(resolve, IDLE_WATCH_MS))
  const after = (await worker.request('usage')).result
  await worker.kill()
  const spent = (usage) => usage.cpuMicros.user + usage.cpuMicros.system
  return {
    startCpuMs: spent(before) / 1_000,
    parkedCpuMsPerSecond: (spent(after) - spent(before)) / 1_000 / (IDLE_WATCH_MS / 1_000),
    rssMb: after.rssBytes / 2 ** 20
  }
}

try {
  const withProviders = await bundleWithProviders()
  const short = await killedSession(0)
  const long = await killedSession(LONG_CHAT_TURNS)
  const loads = []
  for (let index = 0; index < 5; index += 1) {
    loads.push(await measureLoad(short))
  }
  const bareNode = await sample(async () => {
    const startedAt = performance.now()
    spawnSync(process.execPath, ['-e', '0'])
    return performance.now() - startedAt
  })
  const report = {
    runtime: {
      node: process.versions.node,
      electron: process.versions.electron ?? null,
      platform: `${process.platform}-${process.arch}`,
      cpuCount: cpus().length
    },
    package: await measurePackage(),
    bundle: { worker: await measureShippedWorker(), withEveryProvider: withProviders.size },
    coldStartMs: {
      bareNode,
      fromPackages: await sample(() => coldStart(UNBUNDLED_WORKER)),
      fromBundle: await sample(() => coldStart(SHIPPED_WORKER))
    },
    recoveryMs: {
      oneParkedTurn: await sample(() => recover(short)),
      afterLongChat: { turns: LONG_CHAT_TURNS, ...(await sample(() => recover(long))) }
    },
    longChatDatabaseBytes: await databaseBytes(long),
    parkedWorker: {
      startCpuMs: summarize(loads.map((load) => load.startCpuMs)),
      cpuMsPerSecond: summarize(loads.map((load) => load.parkedCpuMsPerSecond)),
      rssMb: summarize(loads.map((load) => load.rssMb))
    }
  }
  console.log(JSON.stringify(report, null, 2))
  if (options.out) {
    await mkdir(dirname(options.out), { recursive: true })
    await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`)
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
