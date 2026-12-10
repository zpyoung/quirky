import { renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PersistedState } from '../../../shared/persisted-state-types'
import { durableWriteTempPath } from '../../durable-file-write'
import {
  hydrateKeyedJsonCache,
  type JsonCacheBaseline
} from '../../sqlite/keyed-json-cache-migration'
import {
  writeKeyedJsonRows,
  type JsonCacheRow,
  type JsonCacheWrite,
  type JsonCacheWriteResult
} from '../../sqlite/keyed-json-row-cache'
import { writeKeyedJsonRowsInBackground } from '../../sqlite/keyed-json-row-cache-worker'
import { getGithubCacheFile, parseGithubCacheSnapshot } from './user-data-path'
import type { StoreRuntimeState } from './store-runtime-state'

type GitHubCache = PersistedState['githubCache']
const SAVE_INTERVAL_MS = 3 * 60_000
const CACHE_VERSION = 1

export class GitHubCacheRows {
  private baseline: JsonCacheBaseline | undefined
  private readonly location: JsonCacheWrite['location']
  private readonly legacyPath: string

  constructor(dataFile: string) {
    this.location = {
      path: join(dirname(dataFile), 'quirky-github-cache.db'),
      version: CACHE_VERSION
    }
    this.legacyPath = getGithubCacheFile(dataFile)
  }

  load(inline: GitHubCache | undefined): { cache: GitHubCache | undefined; needsImport: boolean } {
    this.baseline = undefined
    try {
      const loaded = hydrateKeyedJsonCache({
        location: this.location,
        legacyPath: this.legacyPath,
        parseLegacy: parseGithubCacheSnapshot,
        decodeRows: githubCacheFromRows,
        inline
      })
      this.baseline = loaded.baseline
      return { cache: loaded.value, needsImport: loaded.needsImport }
    } catch (error) {
      console.warn('[persistence] Could not read GitHub cache rows:', error)
      return { cache: inline, needsImport: false }
    }
  }

  async write(cache: GitHubCache): Promise<void> {
    if (this.baseline) {
      this.accept(await writeKeyedJsonRowsInBackground(this.job(cache, this.baseline)))
    }
  }

  writeSync(cache: GitHubCache): void {
    if (this.baseline) {
      this.accept(writeKeyedJsonRows(this.job(cache, this.baseline)))
    }
  }

  private accept(result: JsonCacheWriteResult): void {
    if ('conflict' in result) {
      this.baseline = undefined
    } else if (this.baseline) {
      this.baseline.revision = result.revision
    }
  }

  private job(cache: GitHubCache, baseline: JsonCacheBaseline): JsonCacheWrite {
    const rows: JsonCacheRow[] = []
    for (const [key, value] of Object.entries(cache.pr)) {
      rows.push({ key: `pr:${key}`, value })
    }
    for (const [key, value] of Object.entries(cache.issue)) {
      rows.push({ key: `issue:${key}`, value })
    }
    return { location: this.location, ...baseline, rows }
  }
}

function githubCacheFromRows(rows: readonly JsonCacheRow[]): GitHubCache {
  const pr: [string, unknown][] = []
  const issue: [string, unknown][] = []
  for (const { key, value } of rows) {
    if (key.startsWith('pr:')) {
      pr.push([key.slice(3), value])
    } else if (key.startsWith('issue:')) {
      issue.push([key.slice(6), value])
    }
  }
  // SAFETY: these are the same opaque payloads accepted by the legacy JSON reader.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return { pr: Object.fromEntries(pr), issue: Object.fromEntries(issue) } as GitHubCache
}

type CacheRuntime = Pick<
  StoreRuntimeState,
  | 'dataFile'
  | 'githubCacheDirty'
  | 'githubCacheGeneration'
  | 'githubCacheRows'
  | 'githubCacheTimer'
  | 'pendingGithubCacheWrite'
  | 'profileMaintenancePending'
  | 'quitFlushStarted'
  | 'staleGithubCacheTempCleanup'
  | 'state'
  | 'writesFrozen'
>

export function scheduleGithubCacheSave(runtime: CacheRuntime): void {
  if (
    !runtime.githubCacheRows ||
    !runtime.githubCacheDirty ||
    runtime.githubCacheTimer ||
    runtime.profileMaintenancePending ||
    runtime.quitFlushStarted ||
    runtime.writesFrozen
  ) {
    return
  }
  runtime.githubCacheTimer = setTimeout(() => {
    runtime.githubCacheTimer = null
    if (runtime.profileMaintenancePending || runtime.quitFlushStarted || runtime.writesFrozen) {
      return
    }
    void writeGithubCacheSnapshotAsync(runtime, false).finally(() =>
      scheduleGithubCacheSave(runtime)
    )
  }, SAVE_INTERVAL_MS)
  runtime.githubCacheTimer.unref?.()
}

export function cancelGithubCacheSave(runtime: Pick<CacheRuntime, 'githubCacheTimer'>): void {
  if (runtime.githubCacheTimer) {
    clearTimeout(runtime.githubCacheTimer)
    runtime.githubCacheTimer = null
  }
}

export async function writeGithubCacheSnapshotAsync(
  runtime: CacheRuntime,
  drainToStableGeneration = true,
  signal?: AbortSignal
): Promise<void> {
  if (!runtime.githubCacheDirty) {
    return
  }
  const previousWrite = runtime.pendingGithubCacheWrite ?? runtime.staleGithubCacheTempCleanup
  const nextWrite = previousWrite
    .then(async () => {
      while (runtime.githubCacheDirty && !signal?.aborted) {
        const generation = runtime.githubCacheGeneration
        if (runtime.githubCacheRows) {
          await runtime.githubCacheRows.write(runtime.state.githubCache)
        } else {
          // Compatibility hosts without node:sqlite still own the legacy snapshot.
          const cacheFile = getGithubCacheFile(runtime.dataFile)
          const tmpFile = durableWriteTempPath(cacheFile)
          let renamed = false
          try {
            await writeFile(tmpFile, JSON.stringify(runtime.state.githubCache), 'utf-8')
            if (generation === runtime.githubCacheGeneration) {
              await rename(tmpFile, cacheFile)
              renamed = true
            }
          } finally {
            if (!renamed) {
              await rm(tmpFile).catch(() => {})
            }
          }
        }
        if (generation === runtime.githubCacheGeneration) {
          runtime.githubCacheDirty = false
        }
        if (!drainToStableGeneration) {
          break
        }
      }
    })
    .catch((error: unknown) => {
      console.warn('[persistence] Failed to write GitHub cache:', error)
    })
    .finally(() => {
      if (runtime.pendingGithubCacheWrite === nextWrite) {
        runtime.pendingGithubCacheWrite = null
      }
    })
  runtime.pendingGithubCacheWrite = nextWrite
  await nextWrite
}

export function writeGithubCacheSnapshotSync(runtime: CacheRuntime): void {
  if (!runtime.githubCacheDirty) {
    return
  }
  if (runtime.pendingGithubCacheWrite) {
    void writeGithubCacheSnapshotAsync(runtime)
    return
  }
  try {
    if (runtime.githubCacheRows) {
      runtime.githubCacheRows.writeSync(runtime.state.githubCache)
    } else {
      const cacheFile = getGithubCacheFile(runtime.dataFile)
      const tmpFile = durableWriteTempPath(cacheFile)
      try {
        writeFileSync(tmpFile, JSON.stringify(runtime.state.githubCache), 'utf-8')
        renameSync(tmpFile, cacheFile)
      } catch (error) {
        try {
          unlinkSync(tmpFile)
        } catch {}
        throw error
      }
    }
    runtime.githubCacheDirty = false
  } catch (error) {
    console.warn('[persistence] Failed to write GitHub cache:', error)
    scheduleGithubCacheSave(runtime)
  }
}
