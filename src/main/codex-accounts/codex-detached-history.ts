import { lstat, mkdir, readdir, realpath, unlink } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { parseCodexRolloutThreadId } from '../codex/codex-session-index-heal-state'
import { linkCodexSessionFileAsync } from '../codex/codex-session-link'
import { canUseCodexFileCredentialStore } from './managed-codex-credential-store'

const HISTORY_TREES = ['sessions', 'archived_sessions'] as const
const SESSION_DATE_PARTS = [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/]

/** Keep a second name for known rollouts, never repoint an account or touch its provider store. */
export async function retainDetachedCodexHistory(
  accountId: string,
  assertOwnedHome: () => string
): Promise<void> {
  let conflicts = 0
  let incomplete = false
  try {
    const ownedHome = assertOwnedHome()
    const home = await lstat(ownedHome)
    if (!home.isDirectory()) {
      throw new Error('Not a canonical Codex account home.')
    }
    const accountDir = dirname(ownedHome)
    const accountsRoot = dirname(accountDir)
    if (
      basename(accountsRoot) !== 'codex-accounts' ||
      basename(accountDir) !== accountId ||
      basename(ownedHome) !== 'home'
    ) {
      throw new Error('Codex history cannot be attributed to the detached account directory.')
    }
    const config = await observeEntry(join(ownedHome, 'config.toml'))
    if (
      (config && (!config.isFile() || config.uid !== home.uid || config.nlink !== 1)) ||
      !canUseCodexFileCredentialStore(ownedHome)
    ) {
      console.warn(
        '[codex-accounts] Detached with history in place: credential storage unverified.'
      )
      return
    }
    const archiveRoot = join(dirname(accountsRoot), 'codex-account-history')
    const accountArchive = join(archiveRoot, accountId)
    let archiveReady = false
    for (const tree of HISTORY_TREES) {
      const pending: string[][] = [[tree]]
      for (let parts = pending.pop(); parts; parts = pending.pop()) {
        const directory = join(ownedHome, ...parts)
        const sourceDir = await observeEntry(directory)
        if (!sourceDir) {
          continue
        }
        if (
          !sourceDir.isDirectory() ||
          sourceDir.uid !== home.uid ||
          sourceDir.dev !== home.dev ||
          (await realpath(directory)) !== directory
        ) {
          incomplete = true
          continue
        }
        const datePart = tree === 'sessions' ? SESSION_DATE_PARTS[parts.length - 1] : undefined
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          if (datePart?.test(entry.name)) {
            pending.push([...parts, entry.name])
            continue
          }
          if (!parseCodexRolloutThreadId(entry.name)) {
            continue
          }
          const sourcePath = join(directory, entry.name)
          const source = entry.isFile() ? await observeEntry(sourcePath) : null
          if (!source?.isFile() || source.uid !== home.uid || source.dev !== home.dev) {
            incomplete = true
            continue
          }
          // The bridge used to bring in other homes' rollouts. An extra name is not provenance.
          if (source.nlink !== 1) {
            incomplete = true
            continue
          }
          if (!archiveReady) {
            await ensurePrivateDirectory(archiveRoot, home.uid)
            await ensurePrivateDirectory(accountArchive, home.uid)
            archiveReady = true
          }
          const targetParts = [...parts, entry.name]
          try {
            if (
              (await retainVersion(sourcePath, source, accountArchive, targetParts)) === 'existing'
            ) {
              conflicts += 1
              const variant = ['conflicts', `${source.dev}-${source.ino}`, ...targetParts]
              if (
                (await retainVersion(sourcePath, source, accountArchive, variant)) === 'existing'
              ) {
                incomplete = true
              }
            }
          } catch {
            // Retain other rollouts even if a path races or one link cannot be made.
            incomplete = true
          }
        }
      }
    }
  } catch {
    // An incomplete archive never authorizes removing, moving or replaying the source.
    incomplete = true
  }
  if (conflicts > 0 || incomplete) {
    console.warn('[codex-accounts] Detached with source history in place.', {
      conflicts,
      incomplete
    })
  }
}

async function observeEntry(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

function sameFile(left: Stats | null, right: Stats): boolean {
  return left?.isFile() === true && left.dev === right.dev && left.ino === right.ino
}

async function ensurePrivateDirectory(path: string, uid: number): Promise<void> {
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      throw error
    }
  }
  const entry = await lstat(path)
  if (!entry.isDirectory() || entry.uid !== uid || (entry.mode & 0o077) !== 0) {
    throw new Error('Codex account history archive is not a private directory.')
  }
}

async function retainVersion(
  sourcePath: string,
  source: Stats,
  archive: string,
  parts: readonly string[]
): Promise<'retained' | 'existing'> {
  let directory = archive
  for (const part of parts.slice(0, -1)) {
    directory = join(directory, part)
    await ensurePrivateDirectory(directory, source.uid)
  }
  const target = join(archive, ...parts)
  if ((await realpath(directory)) !== directory || (await realpath(sourcePath)) !== sourcePath) {
    throw new Error('A Codex rollout path changed before retention.')
  }
  const result = await linkCodexSessionFileAsync(sourcePath, target, true)
  if (result === 'failed') {
    throw new Error('Could not retain a Codex rollout without moving or copying it.')
  }
  const linked = await lstat(target)
  if (result === 'existing') {
    return sameFile(linked, source) ? 'retained' : 'existing'
  }
  if (!sameFile(linked, source) || linked.nlink !== 2) {
    // Roll back only the name this attempt added, never the provider's name.
    await unlink(target)
    throw new Error('The Codex rollout changed identity while being retained.')
  }
  return 'retained'
}
