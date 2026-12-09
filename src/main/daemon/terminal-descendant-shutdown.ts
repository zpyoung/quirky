import * as descendantTermination from '../pty-descendant-termination'
import type { ProcessTableReader, DescendantSnapshot } from '../pty-descendant-termination'
import {
  terminateDescendantSnapshotWithVerdict,
  type DescendantTreeVerdict
} from '../pty-descendant-exit-verification'
import { findLoginShellRow } from '../pty-shell-job-preservation'
import { runProcess } from '@quirky/process-host'
import { isShellProcess } from '../../shared/shell-process-detection'
import { psLocaleEnvironment } from '../../shared/ps-locale-environment'
import { executableName } from './pty-subprocess/spawn-file-child-processes'
import {
  SHUTDOWN_DESCENDANT_TABLE_TIMEOUT_MS,
  SHUTDOWN_DESCENDANT_VERIFY_MS
} from './immediate-kill-reply-budget'

// Keep one fresh table for the short burst of verifier polls that follows a shutdown signal.
// This bounds process-table fanout without reusing a completed capture for a later polling round.
let sharedShutdownCapture: {
  promise: ReturnType<ProcessTableReader>
  expires?: ReturnType<typeof setTimeout>
} | null = null

const readShutdownProcessTable: ProcessTableReader = (timeoutMs) => {
  if (sharedShutdownCapture) {
    return sharedShutdownCapture.promise
  }
  const promise = descendantTermination.readProcessTable(timeoutMs)
  sharedShutdownCapture = { promise }
  const clear = (): void => {
    if (sharedShutdownCapture?.promise === promise) {
      sharedShutdownCapture = null
    }
  }
  void promise.then(() => {
    const expires = setTimeout(clear, 25)
    expires.unref?.()
    if (sharedShutdownCapture?.promise === promise) {
      sharedShutdownCapture.expires = expires
    }
  }, clear)
  return promise
}

const LOGIN_SHELL_FLAG = /^(?:-[il]+|--login)$/

async function readProcessCommand(pid: number): Promise<string | null> {
  try {
    const result = await runProcess({
      program: 'ps',
      args: ['-ww', '-o', 'command=', '-p', String(pid)],
      env: psLocaleEnvironment(),
      timeoutMs: SHUTDOWN_DESCENDANT_TABLE_TIMEOUT_MS,
      maxOutputBytes: 16 * 1024
    })
    return result.code === 0 && !result.timedOut && !result.outputTruncated ? result.stdout : null
  } catch {
    return null
  }
}

/** A bare interactive shell under login(1) ignores SIGTERM; scripts and -c commands keep the grace for TERM traps. */
async function findLoginShellPid(snapshot: DescendantSnapshot): Promise<number | undefined> {
  const child = findLoginShellRow(snapshot)
  if (!child) {
    return undefined
  }
  const command = await readProcessCommand(child.pid)
  const [argv0, ...args] = command?.trim().split(/\s+/) ?? []
  const isBareShell =
    argv0 !== undefined &&
    isShellProcess(executableName(argv0)) &&
    args.every((arg) => LOGIN_SHELL_FLAG.test(arg))
  return isBareShell ? child.pid : undefined
}

export async function terminateShutdownDescendants(
  snapshot: DescendantSnapshot,
  shellIsRootChild: boolean
): Promise<DescendantTreeVerdict> {
  if (snapshot.descendants.length === 0) {
    return 'exited'
  }
  return terminateDescendantSnapshotWithVerdict(snapshot, {
    verifyMs: SHUTDOWN_DESCENDANT_VERIFY_MS,
    timeoutMs: SHUTDOWN_DESCENDANT_TABLE_TIMEOUT_MS,
    keepAlive: true,
    requireIdentityBeforeSignal: true,
    readTable: readShutdownProcessTable,
    shellPid: shellIsRootChild ? await findLoginShellPid(snapshot) : undefined
  })
}
