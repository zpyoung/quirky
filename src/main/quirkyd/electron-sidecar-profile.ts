import { lstat, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { isProcessAlive } from '../../shared/serve-bundle-coordination'
import { removeTree } from '../../shared/windows-transient-lock-removal'
import { isDirectChild, isSafeOwnedDirectory } from '../window/owned-temp-staging-root'
import { readRuntimeMetadataAsync } from '../runtime/runtime-metadata'
import { sendQuirkydSidecarRequest } from './quirkyd-sidecar-runtime-client'

const STOP_TIMEOUT_MS = 5_000
const ORPHAN_PROBE_TIMEOUT_MS = 2_000
const PROFILE_PREFIX = 'quirkyd-browser-'
// Why: lives in quirkyd's private data root, so only this instance can name a profile for removal.
const PROFILE_RECORD_FILE = 'browser-sidecar-profile.json'
const ProfileRecord = z.object({ profilePath: z.string() })

// Why short /tmp, not macOS's long tmpdir(): the sidecar binds its runtime socket in its profile.
const TEMPORARY_ROOT = '/tmp'

function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal)
  } catch {
    // The sidecar already exited.
  }
}

export async function stopElectronSidecar(pid: number): Promise<void> {
  signalProcess(pid, 'SIGTERM')
  const deadline = Date.now() + STOP_TIMEOUT_MS
  while (isProcessAlive(pid) && Date.now() < deadline) {
    await delay(50)
  }
  if (isProcessAlive(pid)) {
    signalProcess(pid, 'SIGKILL')
  }
}

/** Unpredictable per start, so no other account can claim the name first. */
export async function createElectronSidecarProfile(quirkydUserDataPath: string): Promise<string> {
  const profilePath = await mkdtemp(join(TEMPORARY_ROOT, PROFILE_PREFIX))
  try {
    await writeFile(
      join(quirkydUserDataPath, PROFILE_RECORD_FILE),
      JSON.stringify({ profilePath }),
      { mode: 0o600 }
    )
  } catch (error) {
    await removeTree(profilePath).catch(() => undefined)
    throw error
  }
  return profilePath
}

async function readRecordedProfile(quirkydUserDataPath: string): Promise<string | null> {
  try {
    const raw = await readFile(join(quirkydUserDataPath, PROFILE_RECORD_FILE), 'utf8')
    const { profilePath } = ProfileRecord.parse(JSON.parse(raw))
    return isDirectChild(TEMPORARY_ROOT, profilePath) &&
      basename(profilePath).startsWith(PROFILE_PREFIX)
      ? profilePath
      : null
  } catch {
    return null
  }
}

async function stopOrphanedSidecar(profilePath: string): Promise<void> {
  const orphan = await readRuntimeMetadataAsync(profilePath).catch(() => null)
  if (!orphan || !isProcessAlive(orphan.pid)) {
    return
  }
  // Answering with its own auth token proves the pid is still that sidecar, not a recycled one.
  const answered = await sendQuirkydSidecarRequest(
    orphan,
    'status.get',
    undefined,
    ORPHAN_PROBE_TIMEOUT_MS
  ).then(
    () => true,
    () => false
  )
  if (answered) {
    await stopElectronSidecar(orphan.pid)
  }
}

/** Remove the profile, and any sidecar still on it, that a crashed or killed quirkyd left behind. */
export async function removeLeftoverElectronSidecarProfile(
  quirkydUserDataPath: string
): Promise<void> {
  const profilePath = await readRecordedProfile(quirkydUserDataPath)
  const stats = profilePath ? await lstat(profilePath).catch(() => null) : null
  if (!profilePath || !stats || !isSafeOwnedDirectory(stats)) {
    return
  }
  await stopOrphanedSidecar(profilePath)
  await removeTree(profilePath).catch((error: unknown) =>
    console.warn('[quirkyd] Leftover Electron browser sidecar data was not removed:', error)
  )
}
