import type * as pty from 'node-pty'
import type { RecognizedAgentProcess } from '../../../shared/agent-process-recognition'
import { readPtySlavePath } from '../../../shared/pty-slave-line-discipline-echo'
import { writeRefused } from '../../../shared/pty-write-settlement'
import { forceKillPosixPtyProcessGroups } from '../../pty/posix-pty-process-groups'
import { signalPosixPtyForegroundGroup } from '../../pty/posix-pty-foreground-group'
import { PendingPtyGroupSweep } from '../../pty/pending-pty-group-sweep'
import { readPtsName } from '../../pty/node-pty-pts-name'
import { isValidPtySize } from '../daemon-pty-size'
import { PtyInputQueueFullError } from '../daemon-errors'
import type { SubprocessHandle } from '../session-subprocess-handle'
import { createPtyForegroundProcessTracker } from './foreground-process-tracker'
import { PtyPreListenerEvents } from './pre-listener-events'
import { ptyProcessNameIsSpawnFile } from './spawn-file-foreground-process'
import { RustPtyHandle } from './rust-pty-handle'

type DisposableNativePty = pty.IPty & {
  destroy?: () => void
  signalProcess?: (signal: string) => void
  // node-pty emits these when its master stream retires; writes then become silent no-ops.
  on?: (event: 'close' | 'error', listener: (error?: unknown) => void) => void
  // False once node-pty's _close() retired the master; Windows never emits 'close' for that.
  _writable?: boolean
}

// Normal exit also retires the master first; let the exit report win before calling input closed.
export const MASTER_CLOSE_EXIT_GRACE_MS = 1_000

export function createDaemonPtySubprocessHandle(args: {
  process: pty.IPty
  shellPath: string
  spawnCwd: string
  env: Record<string, string>
  startupCommandDeliveredInShellArgs: boolean
  reportsChildExitStatus: boolean
  requestedCwd?: string
  sessionId: string
  startupAgentRecognition: RecognizedAgentProcess | null
}): SubprocessHandle {
  const reportsChildExitStatus = args.reportsChildExitStatus
  const proc = args.process
  // node-pty exposes destroy at runtime but omits it from IPty.
  const nativeProc: DisposableNativePty = proc
  const events = new PtyPreListenerEvents()
  let dead = false
  // unlike dead, disposal keeps this false so an in-flight force-kill still lands
  let exited = false
  const groupSweep = new PendingPtyGroupSweep()
  // I/O failure is not exit evidence; keep termination and producer flow control available.
  let ioFailed = false
  let disposed = false
  let masterRetired = false
  let masterError: string | null = null
  let masterRetiredTimer: ReturnType<typeof setTimeout> | null = null
  let inputClosedNotified = false
  let inputClosedListener: ((reason: string) => void) | null = null
  const notifyInputClosed = (reason: string): void => {
    if (dead || inputClosedNotified) {
      return
    }
    inputClosedNotified = true
    inputClosedListener?.(reason)
  }
  const failIo = (operation: 'write' | 'resize'): void => {
    ioFailed = true
    notifyInputClosed(`${operation}_failed`)
  }
  const clearMasterRetiredTimer = (): void => {
    if (masterRetiredTimer) {
      clearTimeout(masterRetiredTimer)
      masterRetiredTimer = null
    }
  }
  const foreground = createPtyForegroundProcessTracker({
    process: proc,
    shellPath: args.shellPath,
    cwd: args.requestedCwd,
    sessionId: args.sessionId,
    startupAgentRecognition: args.startupAgentRecognition,
    isDead: () => dead
  })

  proc.onData((data) => {
    events.acceptData(data)
  })
  const retireMaster = (): void => {
    masterRetired = true
    if (dead || masterRetiredTimer) {
      return
    }
    masterRetiredTimer = setTimeout(() => {
      masterRetiredTimer = null
      notifyInputClosed(masterError ? `master_closed: ${masterError}` : 'master_closed')
    }, MASTER_CLOSE_EXIT_GRACE_MS)
    masterRetiredTimer.unref?.()
  }
  nativeProc.on?.('error', (error) => {
    // node-pty's own handler ran first; only errors that retired the master are input loss.
    if (nativeProc._writable === false) {
      masterError = error instanceof Error ? error.message : String(error)
      retireMaster()
    }
  })
  nativeProc.on?.('close', retireMaster)
  proc.onExit(({ exitCode, signal }) => {
    // Exit listeners may re-enter cleanup; retire signal authority before notifying them.
    dead = true
    clearMasterRetiredTimer()
    exited = true
    foreground.markDead()
    // Why: neutralize kill synchronously so a later async socket-close SIGHUP cannot hit a recycled pid.
    nativeProc.kill = () => {}
    events.acceptExit({
      exitCode,
      signal,
      hostReportsChildExitStatus: reportsChildExitStatus
    })
  })

  const slavePath = readPtySlavePath(proc)
  return {
    pid: proc.pid,
    processNameIsSpawnFile: ptyProcessNameIsSpawnFile(proc),
    // only the login(1) wrapper hides the shell's exit status, and it forks the shell as its child
    shellIsRootChild: !reportsChildExitStatus,
    shellPath: args.shellPath,
    shellCwd: args.spawnCwd,
    shellPathEnv: args.env.PATH,
    ...(slavePath ? { slavePath } : {}),
    ...(args.startupCommandDeliveredInShellArgs
      ? { startupCommandDeliveredInShellArgs: true }
      : {}),
    getForegroundProcess: foreground.getForegroundProcess,
    confirmForegroundProcess: foreground.confirmForegroundProcess,
    confirmShellForeground: foreground.confirmShellForeground,
    ...(proc instanceof RustPtyHandle
      ? {
          watchForegroundExit: (agent, signal) => proc.watchForegroundExit(agent, signal),
          writeWithSettlement: (data) =>
            dead || ioFailed || masterRetired
              ? writeRefused('provider_refused_write')
              : proc.writeWithSettlement(data)
        }
      : {}),
    write: (data) => {
      if (dead || ioFailed || masterRetired) {
        return undefined
      }
      try {
        proc.write(data)
      } catch (error) {
        if (error instanceof PtyInputQueueFullError) {
          return false
        }
        failIo('write')
      }
      return undefined
    },
    isInputClosed: () => dead || ioFailed || masterRetired,
    onInputClosed: (cb) => {
      inputClosedListener = cb
    },
    resize: (cols, rows) => {
      if (dead || ioFailed || masterRetired || !isValidPtySize(cols, rows)) {
        return
      }
      try {
        proc.resize(cols, rows)
      } catch {
        failIo('resize')
      }
    },
    pause: () => {
      if (dead) {
        return
      }
      try {
        proc.pause()
      } catch {
        // Native handle already torn down; flow control is best-effort.
      }
    },
    resume: () => {
      if (dead) {
        return
      }
      try {
        proc.resume()
      } catch {
        // Native handle already torn down; flow control is best-effort.
      }
    },
    clear: () => {
      if (dead || ioFailed) {
        return
      }
      try {
        proc.clear()
      } catch {
        // A clear on a just-exited PTY is best-effort.
      }
    },
    kill: () => {
      if (dead) {
        return
      }
      // A rejected native kill is not proof of exit; the wrapper stays live for a retry.
      proc.kill()
    },
    forceKill: async () => {
      if (dead) {
        return
      }
      // a reaped root frees its pid and TTY for reuse, so a table read that outlives it signals nothing
      await groupSweep.track(
        forceKillPosixPtyProcessGroups(
          proc.pid,
          () => {
            process.kill(proc.pid, 'SIGKILL')
          },
          { ownsRoot: () => !exited }
        ).catch((signalError: unknown) => {
          try {
            proc.kill()
          } catch {
            throw signalError
          }
        })
      )
    },
    signal: (sig) => {
      if (dead) {
        return
      }
      if (nativeProc.signalProcess) {
        try {
          nativeProc.signalProcess(sig)
        } catch {
          /* The process may have exited. */
        }
        return
      }
      const signalRootPid = (): void => {
        try {
          process.kill(proc.pid, sig)
        } catch {
          // Process may already be dead.
        }
      }
      // SIGWINCH belongs to the tty foreground group; destructive signals keep the root-pid target.
      if (sig === 'SIGWINCH') {
        void signalPosixPtyForegroundGroup(proc.pid, readPtsName(proc), sig, signalRootPid, {
          ownsRoot: () => !exited
        })
        return
      }
      signalRootPid()
    },
    onData: (cb) => events.onData(cb),
    onExit: (cb) => events.onExit(cb),
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      dead = true
      clearMasterRetiredTimer()
      inputClosedListener = null
      events.clear()
      // destroy() can asynchronously signal a recycled pid.
      nativeProc.kill = () => {}
      groupSweep.afterSettled(() => {
        try {
          nativeProc.destroy?.()
        } catch {
          // Native handle was already torn down.
        }
      })
    }
  }
}
