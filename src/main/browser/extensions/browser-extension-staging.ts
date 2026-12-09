import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'

const STALE_STAGE_AGE_MS = 15 * 60_000
const STAGED_PACKAGE_PREFIX = 'incoming-'

function stagingDirectory(): string {
  return join(getCanonicalUserDataPath(), 'Browser Extensions', 'staging')
}

export async function createBrowserExtensionStage(): Promise<string> {
  const directory = stagingDirectory()
  await mkdir(directory, { recursive: true, mode: 0o700 })
  return mkdtemp(join(directory, `${STAGED_PACKAGE_PREFIX}${process.pid}-`))
}

export async function removeStagedBrowserExtension(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true }).catch(() => {})
}

function stageProcessExited(owner: string): boolean {
  try {
    process.kill(Number(owner), 0)
    return false
  } catch (error) {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH')
  }
}

/** Preserve stages owned by another live Quirky process, including during app upgrades. */
export async function sweepAbandonedBrowserExtensionStages(
  directory = stagingDirectory(),
  now = Date.now()
): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  })
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(STAGED_PACKAGE_PREFIX)) {
      continue
    }
    const path = join(directory, entry.name)
    const info = await lstat(path).catch(() => null)
    const owner = /^incoming-([1-9][0-9]*)-/.exec(entry.name)?.[1]
    if (
      info?.isDirectory() &&
      (owner ? stageProcessExited(owner) : info.mtimeMs <= now - STALE_STAGE_AGE_MS)
    ) {
      await removeStagedBrowserExtension(path)
    }
  }
}
