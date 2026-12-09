import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { runBrowserCookieFixture } from '../../browser-cookie-electron-fixture'

it('runs cookies in the worker’s Electron session without reading or removing CHIPS', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-worker-cookie-'))
  try {
    const main = join(root, 'fixture.cjs')
    await build({
      entryPoints: [fileURLToPath(new URL('./worker-cookie-electron-fixture.ts', import.meta.url))],
      outfile: main,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron']
    })
    const result = JSON.parse(
      await runBrowserCookieFixture(main, join(root, 'result.json'), { timeoutMs: 20_000 })
    )
    expect(result).toEqual({
      worker: {
        changeEvents: true,
        httpRoundTrip: true,
        creationOrder: true,
        root: true,
        nested: true,
        domain: true,
        enumerable: true,
        filtered: true,
        ordered: true,
        longest: true,
        denied: true,
        partitionRefused: true,
        canonical: true,
        removed: true,
        survivingPath: true,
        stores: true
      },
      chipsUntouched: true,
      defaultHandler: false,
      foreignHandler: false
    })
  } finally {
    await rm(root, { force: true, recursive: true })
  }
}, 25_000)
