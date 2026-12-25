import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

export const PLUGINS = ['issues', 'pipelines', 'project-resources', 'workstreams'] as const
/** Those that also work in the background. */
export const SCHEDULED_PLUGINS = ['issues', 'pipelines', 'workstreams'] as const
export type PluginName = (typeof PLUGINS)[number]

// A worker has its own Date, so it reads the fixture's clock from the file beside it.
const CLOCK_BANNER = `import { readFileSync as __readClock } from 'node:fs'
const __now = () => Number(__readClock(new URL('./clock', import.meta.url), 'utf8'))
globalThis.Date = class extends Date {
  constructor(...args) { super(...(args.length ? args : [__now()])) }
  static now() { return __now() }
}`

let bundles: Promise<string> | null = null

/** Bundles the real worker entries once per test file; each host copies them. */
export function workerBundles(): Promise<string> {
  bundles ??= (async () => {
    const out = await mkdtemp(join(tmpdir(), 'quirky-recovery-bundles-'))
    await Promise.all([
      build({
        entryPoints: [resolve('src/main/plugins/plugin-host-entry.ts')],
        outfile: join(out, 'host.cjs'),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        logLevel: 'silent'
      }),
      ...PLUGINS.map((name) =>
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
          alias: {
            '@quirky/plugin-sdk/live-resources': resolve(
              'src/packages/plugin-sdk/live-resources.js'
            ),
            '@quirky/plugin-sdk/resource-follower': resolve(
              'src/packages/plugin-sdk/resource-follower.js'
            ),
            '@quirky/plugin-sdk/check-results': resolve('src/packages/plugin-sdk/check-results.js'),
            '@quirky/plugin-sdk/paired-text': resolve('src/packages/plugin-sdk/paired-text.js'),
            '@quirky/plugin-sdk/trajectory': resolve('src/packages/plugin-sdk/trajectory.js'),
            '@quirky/plugin-sdk/effect-receipts': resolve(
              'src/packages/plugin-sdk/effect-receipts.js'
            ),
            '@quirky/plugin-sdk': resolve('src/packages/plugin-sdk/worker.js')
          },
          logLevel: 'silent'
        })
      )
    ])
    return out
  })()
  return bundles
}

export async function removeWorkerBundles(): Promise<void> {
  if (bundles) {
    await rm(await bundles, { recursive: true, force: true })
  }
}
