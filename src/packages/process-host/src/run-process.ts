import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createOutputSink } from './bounded-output-sink'
import { killRoot, unrefTimeout } from './child-state'
import { createChildTerminationReporter } from './child-termination-reporter'
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_PROCESS_TIMEOUT_MS,
  type ProcessSpec,
  type ProcessResult,
  type PipedProcessSpec,
  type PipedChildProcess
} from './process-spec'
import { forceTerminateProcessTree, signalProcessTree } from './process-tree-termination'
import { hasSpawnObserver, notifySpawnObserver } from './spawn-observer'
import { resolveSpawn, type ResolvedSpawn } from './spawn-resolution'
import { inFlightWindowsTreeKill } from './windows-tree-kill'
import {
  forceMacosCaptureTree,
  macosCaptureTerminationError,
  spawnMacosCaptureGuardian,
  verifyMacosCaptureTree
} from './macos-capture-custody'

export { WindowsCmdLineBreakError } from './windows-command-line'

function spawnClock() {
  return hasSpawnObserver() ? performance.now() : undefined
}

function observe(resolved: ResolvedSpawn, start: number | undefined) {
  if (start !== undefined) {
    notifySpawnObserver(resolved.file, resolved.args, performance.now() - start)
  }
}

export function spawnProcess(spec: PipedProcessSpec): PipedChildProcess
export function spawnProcess(spec: ProcessSpec): ChildProcess
export function spawnProcess(spec: ProcessSpec): ChildProcess {
  const resolved = resolveSpawn(spec, process.platform)
  const start = spawnClock()
  const child = spawn(resolved.file, [...resolved.args], resolved.options)
  observe(resolved, start)
  return child
}

type Exit = [code: number | null, signal: NodeJS.Signals | null]
const stopGraceMs = 2_000
const unverifiedGraceMs = 10_000

export function runProcess(
  spec: ProcessSpec,
  outputCapture: 'head' | 'tail' = 'head'
): Promise<ProcessResult> {
  if (spec.signal?.aborted) {
    spec.onChildTerminated?.()
    return Promise.resolve({ code: null, signal: null, stdout: '', stderr: '', timedOut: false })
  }
  const limit = spec.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  const custody =
    process.platform === 'darwin' &&
    spec.macosCaptureCustody === true &&
    spec.terminationBarrier === true

  return new Promise((resolve, reject) => {
    const reporter = createChildTerminationReporter(spec.onChildTerminated)
    let child: ChildProcess
    try {
      child = custody ? spawnMacosCaptureGuardian(spec, spawnProcess) : spawnProcess(spec)
    } catch (error) {
      reporter.report()
      reject(error)
      return
    }

    const stdout = createOutputSink(limit, outputCapture)
    const stderr = createOutputSink(limit, outputCapture)
    let timedOut = false
    let settled = false
    let state: 'running' | 'stopping' | 'verified' | 'unverified' = 'running'
    let initialSignal: Promise<boolean> | undefined
    let exit: Exit | undefined
    let close: Exit | undefined
    let error: Error | undefined
    let exitedBeforeStop = false
    let escalation: NodeJS.Timeout | undefined
    let deadline: NodeJS.Timeout | undefined

    function settle(complete: () => void) {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      clearTimeout(escalation)
      clearTimeout(deadline)
      spec.signal?.removeEventListener('abort', stop)
      complete()
    }

    function finish(code: number | null, signal: NodeJS.Signals | null) {
      settle(() =>
        resolve({
          code,
          signal,
          stdout: spec.captureStdoutAsBytes ? '' : stdout.text(),
          ...(spec.captureStdoutAsBytes ? { stdoutBytes: stdout.buffer() } : {}),
          stderr: stderr.text(),
          timedOut,
          outputTruncated: stdout.truncated() || stderr.truncated()
        })
      )
    }

    function finishBarrier() {
      if (custody && state !== 'verified') {
        settle(() => reject(macosCaptureTerminationError()))
      } else if (error) {
        settle(() => reject(error))
      } else {
        finish(...(close ?? exit ?? [null, null]))
      }
    }

    function advanceBarrier() {
      if (state === 'verified' || (!custody && exitedBeforeStop && (close || exit))) {
        finishBarrier()
      } else if (state === 'unverified') {
        deadline ??= unrefTimeout(finishBarrier, unverifiedGraceMs)
      }
    }

    function confirmTermination() {
      state = 'verified'
      reporter.report()
      advanceBarrier()
    }

    const barrier = () =>
      typeof spec.terminationBarrier === 'object' ? spec.terminationBarrier : undefined

    function escalate() {
      if (!spec.terminationBarrier) {
        killRoot(child, 'SIGKILL')
        finish(null, null)
        return
      }
      const first = initialSignal ?? Promise.resolve(false)
      const custom = barrier()
      const windows = process.platform === 'win32'
      function afterEscalation(confirmed: boolean) {
        if (confirmed) {
          confirmTermination()
        } else {
          state = 'unverified'
          if (!custody && (!windows || !inFlightWindowsTreeKill(child))) {
            killRoot(child, 'SIGKILL')
          }
          advanceBarrier()
        }
      }
      if (windows && !custom) {
        void first.then(afterEscalation)
      } else {
        const forced = custody
          ? forceMacosCaptureTree(child)
          : custom
            ? custom.force(child)
            : forceTerminateProcessTree(child)
        void Promise.all([first, forced.catch(() => false)]).then(([signaled, killed]) => {
          afterEscalation(killed || (windows && signaled))
        })
      }
    }

    function stop() {
      if (spec.terminationBarrier) {
        const windows = process.platform === 'win32'
        if (state === 'running') {
          state = 'stopping'
        }
        if (!initialSignal) {
          const custom = barrier()
          if (custody) {
            child.kill()
            initialSignal = Promise.resolve(false)
          } else {
            initialSignal = (
              custom ? custom.signal(child, undefined) : signalProcessTree(child)
            ).catch(() => false)
          }
          if (windows) {
            void initialSignal.then((proven) => {
              if (proven) {
                confirmTermination()
              }
            })
          }
        }
        if (windows) {
          void inFlightWindowsTreeKill(child)?.then((verdict) => {
            if (verdict === 'exited') {
              confirmTermination()
            }
          })
        }
      } else {
        killRoot(child)
      }
      // The Windows taskkill can still be walking the tree after this caller stops waiting.
      escalation ??= unrefTimeout(escalate, stopGraceMs)
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout.write(chunk)
      if (spec.killOnOutputLimit && stdout.truncated()) {
        stop()
      }
    })
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr.write(chunk)
      spec.onStderr?.(chunk)
      if (spec.killOnOutputLimit && stderr.truncated()) {
        stop()
      }
      barrier()?.observeStderr?.(chunk)
    })
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream?.on('error', () => {})
    }

    const timeout =
      spec.timeoutMs === null
        ? undefined
        : unrefTimeout(() => {
            timedOut = true
            stop()
          }, spec.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS)

    spec.signal?.addEventListener('abort', stop, { once: true })
    if (spec.signal?.aborted) {
      stop()
    }

    child.once('error', (cause) => {
      reporter.reportIf(!child.pid)
      if (state === 'running') {
        settle(() => reject(cause))
      } else {
        error = cause
        advanceBarrier()
      }
    })
    child.once('exit', (...result: Exit) => {
      exit = result
      if (state === 'running') {
        exitedBeforeStop = true
      } else {
        advanceBarrier()
      }
    })
    function onClose(result: Exit) {
      reporter.report()
      if (state === 'running') {
        exitedBeforeStop = true
        finish(...result)
      } else {
        close = result
        if (custody) {
          confirmTermination()
        } else {
          advanceBarrier()
        }
      }
    }
    child.once('close', (...result: Exit) => {
      if (!custody) {
        onClose(result)
        return
      }
      void verifyMacosCaptureTree(child).then((quiet) => {
        if (quiet) {
          onClose(result)
        } else if (state === 'running') {
          settle(() => reject(macosCaptureTerminationError()))
        }
      })
    })
    child.stdin?.end(spec.input)
  })
}

export function runProcessSync(spec: ProcessSpec): ProcessResult {
  const resolved = resolveSpawn(spec, process.platform)
  const start = spawnClock()
  try {
    const result = spawnSync(resolved.file, [...resolved.args], {
      ...resolved.options,
      input: spec.input,
      timeout: spec.timeoutMs === null ? undefined : (spec.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS),
      maxBuffer: spec.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
      killSignal: 'SIGKILL',
      encoding: null
    })
    const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
    if (result.error && !timedOut) {
      throw result.error
    }
    const bytes = spec.captureStdoutAsBytes
    return {
      code: result.status,
      signal: result.signal,
      stdout: bytes ? '' : (result.stdout?.toString() ?? ''),
      ...(bytes ? { stdoutBytes: result.stdout ?? Buffer.alloc(0) } : {}),
      stderr: result.stderr?.toString() ?? '',
      outputTruncated: false,
      timedOut
    }
  } finally {
    observe(resolved, start)
  }
}
