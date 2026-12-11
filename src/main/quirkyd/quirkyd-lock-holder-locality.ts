/** Whether a quirkyd lock or peer record was written on this machine, where its PID means something. */
import process from 'node:process'
import {
  profileStateAccessBootIdentity,
  profileStateAccessMachineIdentity
} from '../persistence/profile-state/profile-state-access-identity'
import { readQuirkydProcessIncarnation } from './quirkyd-process-start-time'
import { QuirkydInstanceLockError } from './quirkyd-data-root-privacy'
import {
  quirkydStaleLockReclaimCommand,
  type QuirkydReclaimHintRuntime
} from '../../shared/quirkyd-stale-lock-reclaim'

/**
 * Same boot or same machine on a local disk means its PID can be inspected here. On a shared
 * filesystem a different boot with the same machine ID can belong to a live clone.
 */
export function quirkydLockHolderLocality(
  holder: QuirkydPeerMachine,
  self: QuirkydPeerMachine,
  dataRootIsOnLocalDisk: () => boolean
): 'local' | 'foreign' | 'unknown' {
  if (holder.machineIdentity && self.machineIdentity) {
    if (holder.machineIdentity !== self.machineIdentity) {
      return 'foreign'
    }
    if (holder.bootId && self.bootId && holder.bootId !== self.bootId && !dataRootIsOnLocalDisk()) {
      return 'unknown'
    }
    return 'local'
  }
  if (holder.bootId && holder.bootId === self.bootId) {
    return 'local'
  }
  return dataRootIsOnLocalDisk() ? 'local' : 'unknown'
}

export type QuirkydPeerMachine = { machineIdentity?: string; bootId?: string }

export function currentQuirkydPeerMachine(): QuirkydPeerMachine {
  const machineIdentity = profileStateAccessMachineIdentity()
  const bootId =
    readQuirkydProcessIncarnation(process.pid)?.bootId ?? profileStateAccessBootIdentity()
  return { ...(machineIdentity ? { machineIdentity } : {}), ...(bootId ? { bootId } : {}) }
}

/**
 * Whether a peer's recorded PID means anything here: same machine and kernel boot. A different or
 * unprovable one leaves the peer unverifiable, never exited.
 */
export function quirkydPeerPidIsJudgeableHere(
  peer: QuirkydPeerMachine,
  self: QuirkydPeerMachine,
  dataRootIsOnLocalDisk: () => boolean
): boolean {
  if (peer.bootId && self.bootId && peer.bootId !== self.bootId) {
    return false
  }
  return quirkydLockHolderLocality(peer, self, dataRootIsOnLocalDisk) === 'local'
}

/** A lock this machine cannot judge; on Linux it names the command that checks and clears it. */
export function quirkydLockHolderUnverifiableError(lock: {
  holder: string
  foreign: boolean
  dataRoot: string
  lockPath: string
  /** A quirkyd names its own runtime and entry: managed hosts have no `quirky` or `quirkyd` on PATH. */
  hintRuntime: QuirkydReclaimHintRuntime | null
}): QuirkydInstanceLockError {
  const command = quirkydStaleLockReclaimCommand(lock.dataRoot, lock.hintRuntime)
  const reclaim =
    process.platform === 'linux'
      ? `run \`${command}\` on the machine it ran on to check and clear it, or `
      : ''
  return new QuirkydInstanceLockError(
    'quirkyd_instance_lock_holder_unverifiable',
    `${lock.holder} holds the data root ${lock.dataRoot}${lock.foreign ? ' from another machine' : ''}. ` +
      'Quirky cannot check from here whether it is still running, because this data root may be ' +
      `shared with other machines. Stop it there. If it is not running anywhere, ${reclaim}` +
      `delete ${lock.lockPath} once you are sure.`
  )
}
