import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, vi } from 'vitest'
import type { JsonCacheWrite, JsonCacheWriteResult } from './keyed-json-row-cache'
import type * as CacheWorker from './keyed-json-row-cache-worker'

export function registerKeyedJsonCacheTestWorker(): (
  write: JsonCacheWrite
) => Promise<JsonCacheWriteResult> {
  let directory: string
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'quirky-cache-writer-'))
    await build({
      entryPoints: [resolve('src/main/sqlite/keyed-json-row-cache-worker-entry.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: join(directory, 'cache-worker.cjs')
    })
  })
  afterAll(async () => {
    if (directory) {
      await rm(directory, { recursive: true, force: true })
    }
  })
  return async (write) => {
    const { writeKeyedJsonRowsInBackground } = await vi.importActual<typeof CacheWorker>(
      './keyed-json-row-cache-worker'
    )
    return writeKeyedJsonRowsInBackground(write, join(directory, 'cache-worker.cjs'))
  }
}
