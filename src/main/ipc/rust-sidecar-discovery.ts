import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-environment'
import { currentWorkerEntryLayout } from '../worker-thread-entry-path'

const SIDECAR = 'quirky-sidecar'
let discoveredPath: string | null | undefined
let probe: Promise<void> | undefined
let disabledAfterFailure = false

function explicitSidecarPath(): string | null {
  const path = process.env.QUIRKY_SIDECAR_BIN
  return path && isAbsolute(path) ? path : null
}

function rustWatcherEnabled(): boolean {
  return process.platform === 'darwin' && process.env.QUIRKY_USE_RUST_WATCHER !== '0'
}

function sidecarCandidates(): string[] {
  const { isPackaged, resourcesPath, moduleDir } = currentWorkerEntryLayout(__dirname)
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
    candidates.push(
      resolve(moduleDir, '../../native', SIDECAR, '.build', `darwin-${process.arch}`, SIDECAR)
    )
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
        // An install without the optional native helper uses the Node child.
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

export function disableRustSidecarAfterFailure(): void {
  disabledAfterFailure = true
}

export function resetRustSidecarForTest(): void {
  disabledAfterFailure = false
  discoveredPath = undefined
  probe = undefined
}
