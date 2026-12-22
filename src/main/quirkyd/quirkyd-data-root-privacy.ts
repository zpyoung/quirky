import { chmodSync, statSync } from 'node:fs'
import process from 'node:process'

export type QuirkydInstanceLockCode =
  | 'quirkyd_data_root_unusable'
  | 'quirkyd_data_root_wrong_owner'
  | 'quirkyd_data_root_shared'
  | 'quirkyd_instance_lock_held'
  /** A holder this machine cannot judge, such as one on a shared home; it may still be running. */
  | 'quirkyd_instance_lock_holder_unverifiable'
  | 'quirkyd_instance_lock_foreign_identity'
  | 'quirkyd_instance_lock_unreadable'

export class QuirkydInstanceLockError extends Error {
  constructor(
    readonly code: QuirkydInstanceLockCode,
    message: string
  ) {
    super(message)
    this.name = 'QuirkydInstanceLockError'
  }
}

/**
 * Fail closed on a data root other identities can read or write.
 *
 * Why self-heal first and refuse second: this root holds session and credential state (and, at the
 * default `~/.quirky`, the credential key), so a group- or world-accessible root is a real exposure — but if
 * we own the directory, tightening it is strictly better than refusing to start. We refuse
 * only when the permissions are not ours to fix.
 */
export function assertQuirkydDataRootIsPrivate(dataRoot: string): void {
  let stats
  try {
    stats = statSync(dataRoot)
  } catch (error) {
    throw new QuirkydInstanceLockError(
      'quirkyd_data_root_unusable',
      `Cannot stat the quirkyd data root ${dataRoot}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  const uid = process.getuid?.()
  if (uid !== undefined && stats.uid !== uid) {
    throw new QuirkydInstanceLockError(
      'quirkyd_data_root_wrong_owner',
      `The quirkyd data root ${dataRoot} is owned by uid ${stats.uid}, not by uid ${uid} running ` +
        'this process. Give quirkyd its own data root (QUIRKY_USER_DATA) or chown this one.'
    )
  }
  if ((stats.mode & 0o077) === 0) {
    return
  }
  try {
    chmodSync(dataRoot, 0o700)
  } catch {
    // Fall through to the re-stat, which produces the actionable message.
  }
  let mode: number
  try {
    mode = statSync(dataRoot).mode
  } catch (error) {
    throw new QuirkydInstanceLockError(
      'quirkyd_data_root_unusable',
      `Cannot stat the quirkyd data root ${dataRoot}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if ((mode & 0o077) !== 0) {
    throw new QuirkydInstanceLockError(
      'quirkyd_data_root_shared',
      `The quirkyd data root ${dataRoot} is accessible to other users (mode ` +
        `${(mode & 0o777).toString(8)}) and could not be tightened. quirkyd keeps ` +
        'private session and credential state there, so it refuses to start. Run `chmod 700` on it, or point QUIRKY_USER_DATA ' +
        'at a private directory.'
    )
  }
}
