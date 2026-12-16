import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-environment'
import { currentWorkerEntryLayout } from '../worker-thread-entry-path'
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'

const SIDECAR = 'quirky-sidecar'
const SIDECAR_FAILURE_WINDOW_MS = 60_000
let discoveredPath: string | null | undefined
let probe: Promise<void> | undefined
let disabledAfterFailure = false
let lastFailureAt: number | undefined

function explicitSidecarPath(): string | null {
  const path = process.env.QUIRKY_SIDECAR_BIN
  return path && isAbsolute(path) && hasAppEnvironment() && !getAppEnvironment().isPackaged()
    ? path
    : null
}

function rustWatcherEnabled(): boolean {
  return (
    process.platform === 'darwin' &&
    process.arch === 'arm64' &&
    (isBunCompiledExecutable() || process.env.QUIRKY_USE_RUST_WATCHER !== '0')
  )
}

function sidecarCandidates(): string[] {
  const { isPackaged, resourcesPath, moduleDir } = currentWorkerEntryLayout(__dirname)
  if (isBunCompiledExecutable()) {
    return [join(moduleDir, 'bin', SIDECAR)]
  }
  const candidates: string[] = []
  if (resourcesPath) {
    candidates.push(join(resourcesPath, 'bin', SIDECAR))
  } else if (isPackaged && hasAppEnvironment()) {
    const installRoot = getAppEnvironment().getAppPath()
    if (isAbsolute(installRoot)) {
      candidates.push(join(installRoot, 'bin', SIDECAR))
    }
  }
  // Never derive an executable path from the working directory or a watched root.
  if (!isPackaged && basename(moduleDir) === 'main' && basename(dirname(moduleDir)) === 'out') {
    candidates.push(resolve(moduleDir, '../../native', SIDECAR, '.build', 'darwin-arm64', SIDECAR))
  }
  return candidates
}

export function probeRustSidecar(): Promise<void> | null {
  if (
    !rustWatcherEnabled() ||
    disabledAfterFailure ||
    discoveredPath !== undefined ||
    explicitSidecarPath() ||
    process.env.NODE_ENV === 'test'
  ) {
    return null
  }
  probe ??= (async () => {
    for (const candidate of sidecarCandidates()) {
      try {
        await access(candidate, constants.X_OK)
        discoveredPath = candidate
        return
      } catch {
        // Development and desktop builds without the Rust helper can use the Node child.
      }
    }
    discoveredPath = null
  })()
  return probe
}

export function resolveRustSidecarPath(): string | null {
  return rustWatcherEnabled() && !disabledAfterFailure
    ? (explicitSidecarPath() ?? discoveredPath ?? null)
    : null
}

export function recordRustSidecarFailure(reason: string, permanent = false): boolean {
  // The standalone bundle has no Parcel child; its normal supervisor fuse owns retries.
  if (isBunCompiledExecutable()) {
    return false
  }
  if (disabledAfterFailure) {
    return true
  }
  const now = Date.now()
  if (
    permanent ||
    (lastFailureAt !== undefined && now - lastFailureAt < SIDECAR_FAILURE_WINDOW_MS)
  ) {
    disabledAfterFailure = true
    console.warn(`[parcel-watcher-process] using Parcel for this session: ${reason}`)
  }
  lastFailureAt = now
  return disabledAfterFailure
}

export function recordRustSidecarSpawnFailure(error: unknown): void {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  const reason = error instanceof Error ? error.message : String(error)
  recordRustSidecarFailure(
    `could not start quirky-sidecar (${reason})`,
    code === 'ENOENT' ||
      code === 'ENOTDIR' ||
      code === 'EACCES' ||
      code === 'EPERM' ||
      code === 'ENOEXEC' ||
      code === 'EBADARCH'
  )
}

export function resetRustSidecarForTest(): void {
  disabledAfterFailure = false
  lastFailureAt = undefined
  discoveredPath = undefined
  probe = undefined
}
