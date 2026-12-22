/**
 * The `runtimes/` store's mkdir lock (design D5). Promotion waits for it; store GC only tries it,
 * so a collector never queues behind an install. Both use the install lock's primitives and its
 * 20-minute stale rule.
 */
import { randomUUID } from 'node:crypto'
import { QUIRKYD_RUNTIMES_DIRNAME } from '../../../shared/quirkyd-artifacts'
import type { RemoteInstallTransport } from './remote-install-transport'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import { execHostCommand } from '../../ssh/remote-exec/remote-host-exec'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import { acquireInstallLock, INSTALL_LOCK_STALE_SECONDS } from './remote-install-lock'
import {
  tryCreateInstallLockCommand,
  tryStealInstallLockCommand,
  type InstallLockOwnerFile
} from './remote-install-lock-commands'
import { RELAY_REMOTE_DIR } from '../../ssh/remote-exec/remote-frame-protocol'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/ssh-remote-platform'

export const RUNTIME_STORE_LOCK_NAME = '.store-lock'
/** Names the holder, so a release never removes a lock someone else took after it. */
export const RUNTIME_STORE_LOCK_OWNER_FILENAME = '.holder'

/** The store lock as held by one task. */
export type HeldRuntimeStoreLock = {
  /**
   * POSIX: wraps `command` so the host itself releases this lock when the command exits. A client
   * that stopped waiting (timeout, lost channel) then leaves the lock with the work that is still
   * running, not for the 20-minute stale rule (HH-3).
   */
  releasedByHostOnExit(command: string): string
}

export function remoteNodeRuntimeStoreDir(remoteHome: string): string {
  return joinRemotePath(remoteHome, RELAY_REMOTE_DIR, QUIRKYD_RUNTIMES_DIRNAME)
}

function lockDir(storeDir: string): string {
  return joinRemotePath(storeDir, RUNTIME_STORE_LOCK_NAME)
}

export function posixReleaseOwnedLockCommand(lock: string, owner: InstallLockOwnerFile): string {
  const ownerPath = quotePosixShell(joinRemotePath(lock, owner.fileName))
  return `[ "$(cat ${ownerPath} 2>/dev/null)" = ${quotePosixShell(owner.token)} ] && rm -rf ${quotePosixShell(lock)}`
}

function heldLock(storeDir: string, owner: InstallLockOwnerFile): HeldRuntimeStoreLock {
  return {
    releasedByHostOnExit: (command) => {
      // Why ignore HUP/PIPE: a client that hung up must not stop the release, and capturing the
      // output keeps the release ahead of the first write to a closed channel.
      return (
        `trap '' HUP PIPE; quirky_store_out=$(${command}); quirky_store_status=$?; ` +
        `${posixReleaseOwnedLockCommand(lockDir(storeDir), owner)}; ` +
        `printf '%s\\n' "$quirky_store_out"; exit $quirky_store_status`
      )
    }
  }
}

async function releaseRuntimeStoreLock(
  conn: RemoteInstallTransport,
  storeDir: string,
  owner: InstallLockOwnerFile
): Promise<void> {
  const lock = lockDir(storeDir)
  // Why owner-checked on POSIX: the host may already have released it and another holder taken it.
  const command = `${posixReleaseOwnedLockCommand(lock, owner)} || true`
  await execHostCommand(conn, command).catch((error) => {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
  })
}

/** One attempt, stealing only a stale or previous-boot lock. A missing store is simply not acquired. */
async function tryAcquireRuntimeStoreLock(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  storeDir: string,
  owner: InstallLockOwnerFile,
  signal?: AbortSignal
): Promise<boolean> {
  const lock = lockDir(storeDir)
  try {
    const created = await execHostCommand(conn, tryCreateInstallLockCommand(host, lock, owner), {
      signal
    })
    if (created.trim().endsWith('OK')) {
      return true
    }
    const stolen = await execHostCommand(
      conn,
      tryStealInstallLockCommand(host, lock, INSTALL_LOCK_STALE_SECONDS, owner),
      { signal }
    )
    return stolen.trim().endsWith('OK')
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    signal?.throwIfAborted()
    return false
  }
}

function newOwner(): InstallLockOwnerFile {
  return { fileName: RUNTIME_STORE_LOCK_OWNER_FILENAME, token: randomUUID() }
}

async function runHoldingLock<T>(
  conn: RemoteInstallTransport,
  storeDir: string,
  owner: InstallLockOwnerFile,
  task: (held: HeldRuntimeStoreLock) => Promise<T>
): Promise<T> {
  let value: T
  try {
    value = await task(heldLock(storeDir, owner))
  } catch (error) {
    // Why keep it on an unconfirmed termination: the remote step may still be running.
    if (!isUnconfirmedSshCommandTermination(error)) {
      await releaseRuntimeStoreLock(conn, storeDir, owner)
    }
    throw error
  }
  await releaseRuntimeStoreLock(conn, storeDir, owner)
  return value
}

/** Runs `task` holding the store lock, waiting for it within the deploy bound. */
export async function withRuntimeStoreLock<T>(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  storeDir: string,
  task: (held: HeldRuntimeStoreLock) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const owner = newOwner()
  await acquireInstallLock(conn, storeDir, host, {
    signal,
    lockName: RUNTIME_STORE_LOCK_NAME,
    relayGcClaim: false,
    owner
  })
  return runHoldingLock(conn, storeDir, owner, task)
}

/** Runs `task` only when the lock is free now; null when another holder has it. */
export async function tryWithRuntimeStoreLock<T>(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  storeDir: string,
  task: () => Promise<T>,
  signal?: AbortSignal
): Promise<{ value: T } | null> {
  const owner = newOwner()
  if (!(await tryAcquireRuntimeStoreLock(conn, host, storeDir, owner, signal))) {
    return null
  }
  return { value: await runHoldingLock(conn, storeDir, owner, task) }
}
