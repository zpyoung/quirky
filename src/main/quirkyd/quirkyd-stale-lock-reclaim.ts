/**
 * `--reclaim-stale-lock`: clears a quirkyd instance lock that no automatic start may judge (#32177).
 *
 * A lock on a home other machines may share names a PID that is evidence only on the machine that
 * issued it, so a start after a reboot refuses it rather than guess. This command gathers what this
 * machine can check (same host name, an earlier boot, an old record, nothing answering on this
 * machine at the holder's endpoints), shows it, and clears the lock only when the user confirms
 * with --yes that no other machine sharing the home runs Quirky. Losing contact is never treated as
 * exit without that confirmation.
 */
import { readdirSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { hostname } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import {
  acquireQuirkydInstanceLock,
  QUIRKYD_LOCK_FILE_NAME,
  parseQuirkydInstanceLockRecord,
  type QuirkydInstanceLockHooks,
  type QuirkydLockRecord
} from './quirkyd-instance-lock'
import { readBoundedLockFile } from './quirkyd-instance-lock-reclaim'
import { quirkydLockHolderLocality } from './quirkyd-lock-holder-locality'
import { quirkydDataRootIsOnLocalDisk } from './quirkyd-data-root-locality'
import { readQuirkydProcessIncarnation } from './quirkyd-process-start-time'
import { hasErrorCode } from '../daemon/daemon-process-inspection'
import { resolveUserDataPath } from './quirkyd-app-paths'
import { profileStateAccessMachineIdentity } from '../persistence/profile-state/profile-state-access-identity'
import { readRuntimeMetadata } from '../runtime/runtime-metadata'
import {
  RUNTIME_SOCKET_NAME_REGEX,
  runtimeSocketDirs
} from '../runtime/runtime-rpc/runtime-rpc-socket-metadata'
import {
  QUIRKYD_RECLAIM_STALE_LOCK_FLAG,
  QUIRKYD_STALE_LOCK_DATA_ROOT_FLAG,
  QUIRKYD_STALE_LOCK_EXPECT_NONCE_FLAG,
  QUIRKYD_STALE_LOCK_RECLAIM_EXIT_CODES,
  type QuirkydReclaimHintRuntime,
  type QuirkydStaleLockEvidence,
  type QuirkydStaleLockReclaimStatus
} from '../../shared/quirkyd-stale-lock-reclaim'

// A holder that just took the lock may not be listening yet; its silence would prove nothing.
export const QUIRKYD_STALE_LOCK_MIN_AGE_MS = 2 * 60_000
const ENDPOINT_PROBE_TIMEOUT_MS = 1_500

/** `silent` only on a refusal the OS gives for an endpoint nobody listens on; anything else is not. */
export type QuirkydEndpointProbe = 'answers' | 'silent' | 'unknown'

export type QuirkydStaleLockReclaimHooks = {
  now?: () => number
  hostname?: () => string
  bootId?: () => string | null
  machineIdentity?: () => string | null
  dataRootIsOnLocalDisk?: (dataRoot: string) => boolean
  probeEndpoint?: (endpoint: string) => Promise<QuirkydEndpointProbe>
  lockHooks?: QuirkydInstanceLockHooks
}

export type QuirkydStaleLockReclaimResult = {
  status: QuirkydStaleLockReclaimStatus
  exitCode: number
  lockPath: string
  message: string
  evidence?: QuirkydStaleLockEvidence
}

export async function reclaimStaleQuirkydInstanceLock(
  dataRoot: string,
  options: {
    yes: boolean
    /** Refuse unless the lock still holds this nonce: the record the user approved. */
    expectNonce?: string
    /** Who to name in a refusal's command: a quirkyd names its own runtime, the CLI `quirky serve`. */
    hintRuntime: QuirkydReclaimHintRuntime | null
  },
  hooks: QuirkydStaleLockReclaimHooks = {}
): Promise<QuirkydStaleLockReclaimResult> {
  const lockPath = join(dataRoot, QUIRKYD_LOCK_FILE_NAME)
  const result = (
    status: QuirkydStaleLockReclaimStatus,
    message: string,
    evidence?: QuirkydStaleLockEvidence
  ): QuirkydStaleLockReclaimResult => ({
    status,
    exitCode: QUIRKYD_STALE_LOCK_RECLAIM_EXIT_CODES[status],
    lockPath,
    message,
    ...(evidence ? { evidence } : {})
  })
  const contents = readBoundedLockFile(lockPath)
  if (contents === null) {
    // Only a confirmed absence is "none"; a permission or I/O error hides a lock.
    return lockIsAbsent(lockPath)
      ? result(
          'none',
          `No quirkyd instance lock at ${lockPath}. If a start reported a lock in another data ` +
            `root, re-run with ${QUIRKYD_STALE_LOCK_DATA_ROOT_FLAG} and the directory it named.`
        )
      : result('refused', `The lock ${lockPath} cannot be read. Check it by hand.`)
  }
  const holder = parseQuirkydInstanceLockRecord(contents)
  if (!holder) {
    return result('refused', `The lock ${lockPath} is not a complete record. Check it by hand.`)
  }
  if (options.expectNonce !== undefined && holder.nonce !== options.expectNonce) {
    return result('refused', 'The lock changed after you checked it. Check it again.')
  }
  const currentBoot = (hooks.bootId ?? currentBootId)()
  const checked = await checkStaleLock(dataRoot, lockPath, holder, currentBoot, hooks)
  if ('refusal' in checked) {
    return result('refused', `${checked.refusal} Not reclaiming ${lockPath}.`)
  }
  const { evidence } = checked
  const found =
    `${holder.role === 'desktop' ? 'The Quirky desktop app' : 'quirkyd'} pid ${evidence.pid} on ` +
    `host ${evidence.host} took ${lockPath} ${evidence.ageMinutes} minutes ago, in boot ` +
    `${evidence.bootId} (this machine is now in boot ${evidence.currentBootId}), and nothing ` +
    'answers on this machine at its endpoints. The host name and boot checks cannot rule out ' +
    'another machine with the same host name that shares this home.'
  if (!options.yes) {
    return result(
      'eligible',
      `${found}\nMake sure no other machine sharing this home runs Quirky for this profile, then ` +
        'run the same command again with --yes added.',
      evidence
    )
  }
  try {
    // Why through the normal acquire: it reclaims only this exact record, through the same
    // race-safe rename, and still refuses if that PID is running here under the same identity.
    acquireQuirkydInstanceLock(dataRoot, {
      ...hooks.lockHooks,
      reclaimHintRuntime: options.hintRuntime,
      // Only the record shown above; a reclaimer cut short by the same reboot is just as stale.
      reclaimConfirmed: (record, role) =>
        role === 'holder'
          ? record.nonce === holder.nonce
          : record.host === holder.host && !!record.bootId && record.bootId !== currentBoot
    }).release()
  } catch (error) {
    return result('refused', error instanceof Error ? error.message : String(error), evidence)
  }
  return result('reclaimed', `${found}\nReclaimed ${lockPath}. Quirky can start now.`, evidence)
}

async function checkStaleLock(
  dataRoot: string,
  lockPath: string,
  holder: QuirkydLockRecord,
  bootId: string | null,
  hooks: QuirkydStaleLockReclaimHooks
): Promise<{ refusal: string } | { evidence: QuirkydStaleLockEvidence }> {
  const machineIdentity = (hooks.machineIdentity ?? profileStateAccessMachineIdentity)()
  const self = { ...(machineIdentity ? { machineIdentity } : {}), ...(bootId ? { bootId } : {}) }
  const locality = quirkydLockHolderLocality(holder, self, () =>
    (hooks.dataRootIsOnLocalDisk ?? quirkydDataRootIsOnLocalDisk)(dataRoot)
  )
  // Covers a record from this boot too: the same boot proves the same machine.
  if (locality === 'local') {
    return {
      refusal:
        'This machine can judge this lock itself, so a normal start reclaims it if its holder exited.'
    }
  }
  if (locality === 'foreign') {
    return { refusal: 'The lock was written by another machine (a different machine id).' }
  }
  const host = (hooks.hostname ?? hostname)()
  if (!holder.host) {
    return {
      refusal: 'The lock does not record which host wrote it (an older quirkyd wrote it).'
    }
  }
  if (holder.host !== host) {
    return { refusal: `The lock was written on host ${holder.host}, not this host (${host}).` }
  }
  if (!holder.bootId || !bootId) {
    return { refusal: 'The lock or this machine has no boot id to compare.' }
  }
  const now = (hooks.now ?? Date.now)()
  const writtenMs = Math.max(Date.parse(holder.acquiredAt), statOrNull(lockPath)?.mtimeMs ?? now)
  if (!(now - writtenMs >= QUIRKYD_STALE_LOCK_MIN_AGE_MS)) {
    return {
      refusal: `The lock is less than ${QUIRKYD_STALE_LOCK_MIN_AGE_MS / 60_000} minutes old.`
    }
  }
  const endpoints = await holderEndpoints(dataRoot, holder.pid)
  if (!endpoints) {
    return { refusal: 'The runtime record in the data root cannot be read.' }
  }
  const probe = hooks.probeEndpoint ?? probeQuirkydEndpoint
  for (const endpoint of endpoints) {
    const answer = await probe(endpoint)
    if (answer === 'answers') {
      return {
        refusal: `Something on this machine answers at ${endpoint}, so it may still be running.`
      }
    }
    if (answer === 'unknown') {
      return { refusal: `Whether anything answers at ${endpoint} could not be checked.` }
    }
  }
  return {
    evidence: {
      pid: holder.pid,
      host: holder.host,
      bootId: holder.bootId,
      currentBootId: bootId,
      ageMinutes: Math.round((now - Date.parse(holder.acquiredAt)) / 60_000),
      nonce: holder.nonce
    }
  }
}

/** The holder's sockets and recorded transports; null when its runtime record is unreadable. */
async function holderEndpoints(dataRoot: string, pid: number): Promise<string[] | null> {
  const endpoints = new Set<string>()
  try {
    const metadata = readRuntimeMetadata(dataRoot)
    if (metadata?.pid === pid) {
      for (const transport of metadata.transports ?? []) {
        endpoints.add(transport.endpoint)
      }
    }
    for (const dir of runtimeSocketDirs(dataRoot)) {
      // A long data root relocates the holder's socket; it only listens in a dir this user can read.
      const entries = dir === dataRoot ? readdirSync(dir) : await readdir(dir).catch(() => [])
      entries
        .filter((entry) => RUNTIME_SOCKET_NAME_REGEX.exec(entry)?.[1] === String(pid))
        .forEach((entry) => endpoints.add(join(dir, entry)))
    }
  } catch {
    return null
  }
  return [...endpoints]
}

export function probeQuirkydEndpoint(endpoint: string): Promise<QuirkydEndpointProbe> {
  let target: { path: string } | { host: string; port: number }
  try {
    const url = /^wss?:\/\//u.test(endpoint) ? new URL(endpoint) : null
    const defaultPort = url?.protocol === 'wss:' ? 443 : 80
    // Why strip brackets: URL keeps them around an IPv6 host, which the socket API rejects.
    target = url
      ? { host: url.hostname.replace(/^\[|\]$/gu, ''), port: Number(url.port || defaultPort) }
      : { path: endpoint }
  } catch {
    return Promise.resolve('unknown')
  }
  return new Promise((resolve) => {
    const socket = createConnection(target)
    const finish = (answer: QuirkydEndpointProbe): void => {
      clearTimeout(timer)
      socket.destroy()
      resolve(answer)
    }
    const timer = setTimeout(() => finish('unknown'), ENDPOINT_PROBE_TIMEOUT_MS)
    socket.once('connect', () => finish('answers'))
    socket.once('error', (error: NodeJS.ErrnoException) =>
      finish(error.code === 'ECONNREFUSED' || error.code === 'ENOENT' ? 'silent' : 'unknown')
    )
  })
}

function currentBootId(): string | null {
  return readQuirkydProcessIncarnation(process.pid)?.bootId ?? null
}

function lockIsAbsent(path: string): boolean {
  try {
    statSync(path)
    return false
  } catch (error) {
    return hasErrorCode(error, 'ENOENT')
  }
}

function statOrNull(path: string): { mtimeMs: number } | null {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

/** Prints a result as one line of JSON or as text, the way both entry points report it. */
export function printQuirkydStaleLockReclaimResult(
  result: QuirkydStaleLockReclaimResult,
  json: boolean
): void {
  if (json) {
    console.log(JSON.stringify(result))
    return
  }
  ;(result.status === 'reclaimed' ? console.log : console.error)(result.message)
}

/** `quirkyd --reclaim-stale-lock [--data-root <dir>] [--expect-nonce <nonce>] [--yes] [--json]`. */
export async function runQuirkydStaleLockReclaimCommandAndExit(argv: string[]): Promise<never> {
  const args = argv.slice(1)
  const json = args.includes('--json')
  const valueFlags = [QUIRKYD_STALE_LOCK_DATA_ROOT_FLAG, QUIRKYD_STALE_LOCK_EXPECT_NONCE_FLAG]
  const valueIndexes = valueFlags.map((flag) => args.indexOf(flag)).filter((index) => index !== -1)
  const valueOf = (flag: string): string | undefined => {
    const index = args.indexOf(flag)
    return index === -1 ? undefined : (args[index + 1] ?? '')
  }
  const dataRoot = valueOf(QUIRKYD_STALE_LOCK_DATA_ROOT_FLAG) ?? resolveUserDataPath()
  const expectNonce = valueOf(QUIRKYD_STALE_LOCK_EXPECT_NONCE_FLAG)
  const unknown = args.filter(
    (arg, index) =>
      !['--yes', '--json', ...valueFlags].includes(arg) && !valueIndexes.includes(index - 1)
  )
  // A missing value must never fall through to another data root or nonce, nor read a flag as one.
  const badValue = (value: string | undefined): boolean =>
    value !== undefined && (!value.trim() || value.startsWith('-'))
  if (!dataRoot || badValue(dataRoot) || badValue(expectNonce) || unknown.length) {
    console.error(
      `Usage: quirkyd ${QUIRKYD_RECLAIM_STALE_LOCK_FLAG} [${QUIRKYD_STALE_LOCK_DATA_ROOT_FLAG} <dir>] [${QUIRKYD_STALE_LOCK_EXPECT_NONCE_FLAG} <nonce>] [--yes] [--json]`
    )
    process.exit(QUIRKYD_STALE_LOCK_RECLAIM_EXIT_CODES.refused)
  }
  const result = await reclaimStaleQuirkydInstanceLock(dataRoot, {
    yes: args.includes('--yes'),
    ...(expectNonce !== undefined ? { expectNonce } : {}),
    hintRuntime: { execPath: process.execPath, entry: process.argv[1] }
  })
  printQuirkydStaleLockReclaimResult(result, json)
  process.exit(result.exitCode)
}
