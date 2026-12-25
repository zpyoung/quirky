import { renameSync, writeFileSync } from 'node:fs'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import {
  pluginManifestSchema,
  type PluginManifest
} from '../../../src/shared/plugins/plugin-manifest'

export const PLUGINS = ['issues', 'pipelines', 'project-resources', 'workstreams'] as const
/** Those that also work in the background. */
export const SCHEDULED_PLUGINS = ['issues', 'pipelines', 'workstreams'] as const

/** What `quirky plugin pack` made. `wrapper` stands between the host and the packed worker. */
export type PackedRelease = { path: string; manifest: PluginManifest; wrapper?: string }

// A worker has its own Date, so it reads the fixture's clock from the file beside it.
const CLOCK_BANNER = `import { readFileSync as __readClock } from 'node:fs'
const __now = () => Number(__readClock(new URL('./clock', import.meta.url), 'utf8'))
globalThis.Date = class extends Date {
  constructor(...args) { super(...(args.length ? args : [__now()])) }
  static now() { return __now() }
}`

/** Replaces the file in one step: a worker reads it at any moment, and an emptied one reads as 1970. */
export function setWorkerClock(worker: string, now: number): void {
  const clock = join(worker, 'clock')
  writeFileSync(`${clock}.next`, String(now))
  renameSync(`${clock}.next`, clock)
}

const PACKED_WORKER = `export default (await import('./release/worker.mjs')).default`

let hostBundle: Promise<string> | null = null
let sourceBundles: Promise<string> | null = null

function bundledHostEntry(): Promise<string> {
  hostBundle ??= (async () => {
    const out = await mkdtemp(join(tmpdir(), 'quirky-recovery-host-'))
    await build({
      entryPoints: [resolve('src/main/plugins/plugin-host-entry.ts')],
      outfile: join(out, 'host.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent'
    })
    return out
  })()
  return hostBundle
}

/** Bundles the real worker entries once per test file; each host copies them. */
function sourceWorkers(): Promise<string> {
  sourceBundles ??= (async () => {
    const out = await mkdtemp(join(tmpdir(), 'quirky-recovery-bundles-'))
    await Promise.all(
      PLUGINS.map((name) =>
        build({
          entryPoints: [resolve(`plugins/${name}/src/worker.ts`)],
          outfile: join(out, name, 'worker.mjs'),
          bundle: true,
          // The options `quirky plugin build` packs a release with.
          platform: 'neutral',
          external: ['node:*'],
          format: 'esm',
          target: 'es2022',
          banner: { js: CLOCK_BANNER },
          logLevel: 'silent'
        })
      )
    )
    return out
  })()
  return sourceBundles
}

/** Keeps the packed bytes as they are and gives their worker the fixture's clock. */
async function unpackReleases(releases: Iterable<PackedRelease>, plugins: string): Promise<void> {
  for (const { path, manifest, wrapper = PACKED_WORKER } of releases) {
    const root = join(plugins, manifest.id)
    await cp(path, join(root, 'release'), { recursive: true })
    await writeFile(join(root, 'worker.mjs'), `${CLOCK_BANNER}\n${wrapper}\n`)
  }
}

async function readManifest(name: (typeof PLUGINS)[number]) {
  const text = await readFile(resolve(`plugins/${name}/quirky-plugin.json`), 'utf8')
  return pluginManifestSchema.parse(JSON.parse(text.replace('__FIRST_V2_HOST__', '2.0.0')))
}

/** Installs the workers in this checkout, or only the given releases, beside the real host entry. */
export async function installWorkers(
  plugins: string,
  releases?: readonly PackedRelease[]
): Promise<PluginManifest[]> {
  await cp(await bundledHostEntry(), plugins, { recursive: true })
  if (!releases) {
    await cp(await sourceWorkers(), plugins, { recursive: true })
    return Promise.all(PLUGINS.map(readManifest))
  }
  await unpackReleases(releases, plugins)
  return releases.map(({ manifest }) => manifest)
}

export async function removeWorkerBundles(): Promise<void> {
  for (const bundle of [hostBundle, sourceBundles]) {
    if (bundle) {
      await rm(await bundle, { recursive: true, force: true })
    }
  }
}
