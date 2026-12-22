/**
 * Puts the pinned Node beside the quirkyd slots, at `runtimes/node-<executableSha256>/bin/node`
 * (design D2/D5), where `selectQuirkydSlotRuntimeCommand` resolves a slot's `.runtime-node`.
 * The OpenCode vault reader uses the same store on SSH hosts (design D4a).
 *
 * The official archive is uploaded as published and extracted on the host; the executable's
 * hash is checked there before it is published. Promotion runs under the store lock that
 * store GC also takes (design D5); nothing here deletes a runtime.
 */
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  pinnedNodeRuntimeAsset,
  NODE_RUNTIME_PIN,
  nodeRuntimeExecutablePath,
  type NodeRuntimeTarget
} from '../../../shared/node-runtime-pin'
import {
  QUIRKYD_NODE_RUNTIME_DIR_PREFIX,
  QUIRKYD_NODE_RUNTIME_POSIX_EXECUTABLE,
  QUIRKYD_RUNTIMES_DIRNAME,
  quirkydNodeRuntimeExecutable
} from '../../../shared/quirkyd-artifacts'
import type { QuirkydHostTransport } from '../../ssh/quirkyd-host-transport'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { uploadRelayDirectory } from './remote-install-transfers'
import { remoteSha256Command } from './remote-sha256-command'
import { stageNodeRuntimeArchive } from './remote-node-runtime-host-download'
import {
  joinRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/ssh-remote-platform'
import { withRuntimeStoreLock, type HeldRuntimeStoreLock } from './remote-node-runtime-store-lock'
import {
  assertRemoteNodeRuntimePromoted,
  assertRemoteNodeRuntimeStoreExecutable,
  REMOTE_NODE_RUNTIME_EXIT_PREFIX,
  REMOTE_NODE_RUNTIME_NOEXEC,
  REMOTE_NODE_RUNTIME_MISSING,
  REMOTE_NODE_RUNTIME_READY,
  REMOTE_NODE_RUNTIME_SELFTEST_FAILED,
  REMOTE_NODE_RUNTIME_VERIFIED_MARKER
} from '../../ssh/quirkyd-remote-node-runtime-report'

const VERIFIED_MARKER = REMOTE_NODE_RUNTIME_VERIFIED_MARKER
/**
 * Any step that reads the whole ~110 MiB executable (probe hash, extract, self-test) takes minutes
 * on slow storage (HH-3).
 */
export const NODE_RUNTIME_PROMOTE_TIMEOUT_MS = 300_000
/** Upload stages sit in the store beside the runtimes they become; store GC sweeps stale ones. */
export const RUNTIME_STORE_STAGE_PREFIX = '.stage-'

/** `<storeParent>/runtimes/node-<executableSha256>`, the one host layout (design D5). */
function nodeRuntimeStoreDir(storeParent: string, target: NodeRuntimeTarget): string {
  return joinRemotePath(
    storeParent,
    QUIRKYD_RUNTIMES_DIRNAME,
    `${QUIRKYD_NODE_RUNTIME_DIR_PREFIX}${pinnedNodeRuntimeAsset(target).executableSha256}`
  )
}

/**
 * The runtime directory beside a version dir (an quirkyd slot or a relay install); the slot
 * selector computes the same path, and the vault reader shares the store.
 */
export function remoteNodeRuntimeDir(slotDir: string, target: NodeRuntimeTarget): string {
  return nodeRuntimeStoreDir(remoteDirname(slotDir.replace(/\/+$/, '')), target)
}

/** The executable inside a POSIX runtime directory. */
export function posixNodeRuntimeExecutable(runtimeDir: string): string {
  return joinRemotePath(runtimeDir, ...QUIRKYD_NODE_RUNTIME_POSIX_EXECUTABLE.split('/'))
}

/** A per-installer stage beside the runtime; its dot prefix keeps it out of `node-*` listings. */
export function nodeRuntimeStageDir(runtimeDir: string, token: string): string {
  return joinRemotePath(
    remoteDirname(runtimeDir),
    `${RUNTIME_STORE_STAGE_PREFIX}${basename(runtimeDir)}-${token}`
  )
}

/**
 * Creates the stage and runs a two-line script from it, so a store that can't run programs (a
 * `noexec` home) is named before the ~40 MiB upload instead of failing the self-test after it.
 */
export function createExecProbedStageCommand(stageDir: string): string {
  const stage = quotePosixShell(stageDir)
  const probe = quotePosixShell(joinRemotePath(stageDir, '.exec-probe'))
  return (
    // Why the probe write may fail quietly: a full disk is diagnosed by the upload that follows.
    `mkdir -p ${stage} && { if printf '#!/bin/sh\\necho ok\\n' > ${probe} 2>/dev/null && chmod 700 ${probe}; then ` +
    `quirky_x=$(${probe} 2>&1); quirky_x_status=$?; rm -f ${probe}; ` +
    `[ "$quirky_x_status" = 0 ] || { echo ${REMOTE_NODE_RUNTIME_NOEXEC}; ` +
    `echo "${REMOTE_NODE_RUNTIME_EXIT_PREFIX}$quirky_x_status"; printf '%s\\n' "$quirky_x" | head -c 2000; }; ` +
    `else rm -f ${probe}; fi; }`
  )
}

/** Ready only when the executable hashes to the pin and reports the pinned version. */
export function probeRemoteNodeRuntimeCommand(
  runtimeDir: string,
  target: NodeRuntimeTarget
): string {
  const executable = quotePosixShell(posixNodeRuntimeExecutable(runtimeDir))
  const verified = quotePosixShell(joinRemotePath(runtimeDir, VERIFIED_MARKER))
  return (
    `if [ -f ${verified} ] && [ -x ${executable} ] && ` +
    `[ "$(${remoteSha256Command(executable)})" = ${quotePosixShell(pinnedNodeRuntimeAsset(target).executableSha256)} ]; ` +
    `then echo ${REMOTE_NODE_RUNTIME_READY}; else echo ${REMOTE_NODE_RUNTIME_MISSING}; fi`
  )
}

/**
 * Extract, verify, self-test and publish. The executable is renamed into place file-by-file,
 * so a concurrent installer of the same pin only ever replaces identical verified bytes.
 */
export function promoteRemoteNodeRuntimeCommand(args: {
  stageDir: string
  archive: string
  runtimeDir: string
  target: NodeRuntimeTarget
  token: string
}): string {
  const asset = pinnedNodeRuntimeAsset(args.target)
  const member = nodeRuntimeExecutablePath(asset.archive)
  const stage = quotePosixShell(args.stageDir)
  const extracted = quotePosixShell(joinRemotePath(args.stageDir, ...member.split('/')))
  const binDir = quotePosixShell(joinRemotePath(args.runtimeDir, 'bin'))
  const temporary = quotePosixShell(joinRemotePath(args.runtimeDir, 'bin', `node.${args.token}`))
  const executable = quotePosixShell(posixNodeRuntimeExecutable(args.runtimeDir))
  const verified = quotePosixShell(joinRemotePath(args.runtimeDir, VERIFIED_MARKER))
  return [
    `cd ${stage} || exit 1`,
    `tar -xzf ${quotePosixShell(joinRemotePath(args.stageDir, args.archive))} ${quotePosixShell(member)} || { echo QUIRKY_NODE_RUNTIME_EXTRACT_FAILED; exit 1; }`,
    `[ "$(${remoteSha256Command(extracted)})" = ${quotePosixShell(asset.executableSha256)} ] || { echo QUIRKY_NODE_RUNTIME_HASH_MISMATCH; exit 1; }`,
    `chmod 755 ${extracted}`,
    // Why run it: executing is the only reliable check for noexec mounts and a wrong libc.
    // Exit 0 on refusal so the caller receives the loader's words to classify, not a bare exit 1.
    `{ quirky_rt_out=$(${extracted} --version 2>&1); quirky_rt_status=$?; ` +
      `[ "$quirky_rt_out" = ${quotePosixShell(`v${NODE_RUNTIME_PIN.version}`)} ] || ` +
      `{ echo ${REMOTE_NODE_RUNTIME_SELFTEST_FAILED}; echo "${REMOTE_NODE_RUNTIME_EXIT_PREFIX}$quirky_rt_status"; ` +
      `printf '%s\\n' "$quirky_rt_out" | head -c 4000; exit 0; }; }`,
    `mkdir -p ${binDir}`,
    `mv -f ${extracted} ${temporary}`,
    `mv -f ${temporary} ${executable}`,
    `: > ${verified}`,
    `echo ${REMOTE_NODE_RUNTIME_READY}`
  ].join(' && ')
}

/**
 * The under-lock step as one host command: publish unless a sibling already did while this client
 * uploaded. One command, so the host's lock release covers the re-hash as well as the promote.
 */
export function recheckAndPromoteRemoteNodeRuntimeCommand(
  args: Parameters<typeof promoteRemoteNodeRuntimeCommand>[0]
): string {
  const probe = probeRemoteNodeRuntimeCommand(args.runtimeDir, args.target)
  return (
    `if [ "$(${probe})" = ${REMOTE_NODE_RUNTIME_READY} ]; then echo ${REMOTE_NODE_RUNTIME_READY}; ` +
    `else ${promoteRemoteNodeRuntimeCommand(args)}; fi`
  )
}

export type RemoteRuntimeStep = <T>(operation: () => Promise<T>) => Promise<T>

const runDirectly: RemoteRuntimeStep = (operation) => operation()

export type EnsuredRemoteNodeRuntime = {
  executable: string
  transfer: 'cached' | 'uploaded' | 'host-downloaded'
}

/**
 * Ensures the runtime beside `slotDir` exists on the host, uploading the pinned archive only
 * when needed, and returns its executable and whether this call uploaded it.
 */
export async function ensureRemoteQuirkydNodeRuntime(options: {
  conn: QuirkydHostTransport
  host: RemoteHostPlatform
  slotDir: string
  target: NodeRuntimeTarget
  /** The locally verified pinned archive (pinned-runtime-materializer). */
  archivePath: () => Promise<string>
  /** Where a hand-copied archive makes `archivePath` succeed offline; named when every download fails. */
  offlineArchivePath?: string
  signal?: AbortSignal
  /** Wraps each host round trip, so a caller can tell an unconfirmed channel from a local failure. */
  remoteStep?: RemoteRuntimeStep
}): Promise<EnsuredRemoteNodeRuntime> {
  const { conn, host, target, signal } = options
  const remoteStep = options.remoteStep ?? runDirectly
  const exec = (command: string, execOptions: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
    remoteStep(() => execCommand(conn, command, execOptions))
  const runtimeDir = remoteNodeRuntimeDir(options.slotDir, target)
  const executable = joinRemotePath(runtimeDir, ...quirkydNodeRuntimeExecutable().split('/'))
  const token = randomBytes(8).toString('hex')
  const stageDir = nodeRuntimeStageDir(runtimeDir, token)
  const probe = await exec(probeRemoteNodeRuntimeCommand(runtimeDir, target), {
    signal,
    timeoutMs: NODE_RUNTIME_PROMOTE_TIMEOUT_MS
  })
  if (probe.trim() === REMOTE_NODE_RUNTIME_READY) {
    return { executable, transfer: 'cached' }
  }
  const cleanupStage = `rm -rf ${quotePosixShell(stageDir)}`
  let localStage: string | undefined
  let stageUnconfirmed = false
  try {
    // Why before the archive: fetching it may download, and a noexec store would waste both.
    assertRemoteNodeRuntimeStoreExecutable(
      await exec(createExecProbedStageCommand(stageDir), { signal }),
      remoteDirname(runtimeDir)
    )
    const { archive } = await stageNodeRuntimeArchive({
      ...options,
      exec,
      stageDir,
      upload: (dir) =>
        remoteStep(() => uploadRelayDirectory(conn, dir, stageDir, host, { signal })),
      onLocalStage: (dir) => (localStage = dir)
    })
    const runLocked = (command: string): Promise<string> =>
      execCommand(conn, command, {
        signal,
        timeoutMs: NODE_RUNTIME_PROMOTE_TIMEOUT_MS
      })
    // Why re-probe under the lock: a sibling installer may have published this pin while we uploaded.
    const recheckAndPromote = async (held: HeldRuntimeStoreLock): Promise<string> => {
      return runLocked(
        held.releasedByHostOnExit(
          recheckAndPromoteRemoteNodeRuntimeCommand({
            stageDir,
            archive,
            runtimeDir,
            target,
            token
          })
        )
      )
    }
    const promoted = await remoteStep(() =>
      withRuntimeStoreLock(conn, host, remoteDirname(runtimeDir), recheckAndPromote, signal)
    )
    assertRemoteNodeRuntimePromoted(promoted)
    return { executable, transfer: localStage ? 'uploaded' : 'host-downloaded' }
  } catch (error) {
    stageUnconfirmed = isUnconfirmedSshCommandTermination(error)
    throw error
  } finally {
    if (localStage) {
      await rm(localStage, { recursive: true, force: true }).catch(() => {})
    }
    // A transfer that may still be writing keeps its stage; loss of contact is not an exit.
    if (!stageUnconfirmed) {
      await exec(cleanupStage).catch(() => {})
    }
  }
}
