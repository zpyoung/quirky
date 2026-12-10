import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { nodeFileContentsEqualSync } from '../../shared/node-file-content-equality'
import {
  copyFileWithWindowsRetry,
  renameFileWithWindowsRetry,
  renameFileWithWindowsRetryAsync
} from '../../shared/windows-retry-file-operations'

export { copyFileWithWindowsRetry, renameFileWithWindowsRetry, renameFileWithWindowsRetryAsync }

export function writeFileAtomically(
  targetPath: string,
  contents: string | Uint8Array,
  options?: { mode?: number }
): void {
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmpPath, contents, { encoding: 'utf-8', mode: options?.mode })
    renameFileWithWindowsRetry(tmpPath, targetPath)
  } catch (error) {
    rmSync(tmpPath, { force: true })
    throw error
  }
}

// A conflicting credential must not outlive a logout as a kept copy.
type GuardedFileOptions = { mode?: number; credential?: boolean }

export function writeFileAtomicallyIfUnchanged(
  targetPath: string,
  expectedContents: string | null,
  contents: string,
  options?: GuardedFileOptions
): boolean {
  return attemptGuardedAtomicWrite(targetPath, expectedContents, contents, options)
}

export function removeFileAtomicallyIfUnchanged(
  targetPath: string,
  expectedContents: string,
  options?: GuardedFileOptions
): boolean {
  const heldPath = getGuardedOperationHeldPath(targetPath)
  const keep = !options?.credential
  releaseHeldFile(heldPath, targetPath, true, keep)
  try {
    assertHardLinkPublicationSupported(targetPath, targetPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
  try {
    renameFileWithWindowsRetry(targetPath, heldPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
  let removed = false
  try {
    if (!nodeFileContentsEqualSync(heldPath, expectedContents)) {
      return false
    }
    rmSync(heldPath, { force: true })
    removed = true
    return !existsSync(targetPath)
  } finally {
    if (!removed) {
      releaseHeldFile(heldPath, targetPath, true, keep)
    }
  }
}

export function recoverInterruptedGuardedFileOperation(
  targetPath: string,
  options?: GuardedFileOptions
): void {
  releaseHeldFile(getGuardedOperationHeldPath(targetPath), targetPath, true, !options?.credential)
}

function getGuardedOperationHeldPath(targetPath: string): string {
  return `${targetPath}.quirky-guarded`
}

function releaseHeldFile(
  heldPath: string,
  targetPath: string,
  restore: boolean,
  keep: boolean
): void {
  try {
    if (!lstatSync(heldPath, { throwIfNoEntry: false })) {
      return
    }
    if (restore && publishFileWithoutOverwrite(heldPath, targetPath)) {
      rmSync(heldPath, { force: true })
      return
    }
    if (!keep) {
      rmSync(heldPath, { force: true })
      return
    }
    // Only conflicts need a read. Use content names so a crash or repeated conflict reuses its copy.
    const bytes = readFileSync(heldPath)
    if (fileMatches(targetPath, bytes)) {
      rmSync(heldPath, { force: true })
      return
    }
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    const base = `${targetPath}.quirky-kept-${hash}`
    for (let attempt = 0; attempt < 16; attempt++) {
      const keptPath = attempt === 0 ? base : `${base}-${attempt}`
      // Linking keeps the held file's mode and never replaces a name another writer took.
      if (publishFileWithoutOverwrite(heldPath, keptPath) || fileMatches(keptPath, bytes)) {
        rmSync(heldPath, { force: true })
        return
      }
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return
    }
    throw error
  }
  // Leave the original at the held name when it cannot be kept; the next write can retry.
  throw new Error(`Could not keep an earlier version of ${targetPath}`)
}

function fileMatches(path: string, bytes: Buffer): boolean {
  try {
    return nodeFileContentsEqualSync(path, bytes)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

function attemptGuardedAtomicWrite(
  targetPath: string,
  expectedContents: string | null,
  contents: string,
  options?: GuardedFileOptions
): boolean {
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`
  const heldPath = getGuardedOperationHeldPath(targetPath)
  const keep = !options?.credential
  releaseHeldFile(heldPath, targetPath, true, keep)
  try {
    writeFileSync(tmpPath, contents, { encoding: 'utf-8', mode: options?.mode })
    if (expectedContents === null) {
      return publishFileWithoutOverwrite(tmpPath, targetPath)
    }
    assertHardLinkPublicationSupported(tmpPath, targetPath)
    try {
      renameFileWithWindowsRetry(targetPath, heldPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return false
      }
      throw error
    }
    let published: boolean | undefined
    try {
      if (!nodeFileContentsEqualSync(heldPath, expectedContents)) {
        return false
      }
      published = publishFileWithoutOverwrite(tmpPath, targetPath)
      if (published) {
        rmSync(heldPath, { force: true })
      }
      return published
    } finally {
      if (!published) {
        // A different writer already won if publishing returned false, even if its file vanishes.
        releaseHeldFile(heldPath, targetPath, published === undefined, keep)
      }
    }
  } finally {
    rmSync(tmpPath, { force: true })
  }
}

function assertHardLinkPublicationSupported(sourcePath: string, targetPath: string): void {
  const probePath = `${targetPath}.${process.pid}.${randomUUID()}.link-probe`
  try {
    if (!publishFileWithoutOverwrite(sourcePath, probePath)) {
      throw new Error(`Guarded file publication probe already exists: ${probePath}`)
    }
  } finally {
    rmSync(probePath, { force: true })
  }
}

export function publishFileWithoutOverwrite(sourcePath: string, targetPath: string): boolean {
  try {
    linkSync(sourcePath, targetPath)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false
    }
    throw error
  }
}
