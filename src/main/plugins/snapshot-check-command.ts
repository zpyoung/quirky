import { spawnProcess } from '@quirky/process-host'
import { forceTerminateProcessTree } from '@quirky/process-host/process-tree-termination'
import { stripAnsiEscapeSequences } from '../../shared/ansi-escape-sequences'

const MAX_OUTPUT_BYTES = 32 * 1024
const STOP_GRACE_MS = 1_500

export type SnapshotCommandOutcome = {
  exitCode: number | null
  timedOut: boolean
  cancelled: boolean
  stdout: string
  stderr: string
}

function capOutput(value: string): string {
  const clean = stripAnsiEscapeSequences(value)
  if (Buffer.byteLength(clean) <= MAX_OUTPUT_BYTES) {
    return clean
  }
  return clean.slice(-MAX_OUTPUT_BYTES)
}

export function buildSanitizedEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {}
  for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'USER', 'TERM']) {
    if (process.env[key] !== undefined) {
      base[key] = process.env[key]
    }
  }
  if (extra) {
    Object.assign(base, extra)
  }
  return base
}

// Why: a detached check outlives a crashed host; this kills its group when the host's pipe closes.
function endGroupWithHost(pgid: number): () => void {
  const watchdog = spawnProcess({
    program: '/bin/sh',
    args: ['-c', 'read -r _; kill -s KILL -- "-$1"', 'sh', String(pgid)],
    detached: true,
    env: buildSanitizedEnv(),
    stdio: ['pipe', 'ignore', 'ignore']
  })
  watchdog.on('error', () => {})
  return () => {
    // Kill before closing the pipe, or the close would fire it.
    watchdog.kill('SIGKILL')
    watchdog.stdin?.destroy()
  }
}

/** Runs one check in its own process group, which is gone by the time this resolves. */
export async function runBoundedCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutSeconds: number,
  signal: AbortSignal
): Promise<SnapshotCommandOutcome> {
  const { promise, resolve: finish } = Promise.withResolvers<number | null>()
  let stdout = ''
  let stderr = ''
  let timedOut = false
  let cancelled = false
  let forceKillTimer: NodeJS.Timeout | undefined

  const child = spawnProcess({
    program: '/bin/sh',
    args: ['-c', command],
    cwd,
    detached: true,
    env
  })
  const releaseWatchdog = child.pid ? endGroupWithHost(child.pid) : () => {}

  const signalGroup = (name: NodeJS.Signals) => {
    if (child.pid) {
      try {
        process.kill(-child.pid, name)
        return
      } catch {
        // The group is already gone; fall back to the shell itself.
      }
    }
    child.kill(name)
  }

  const stop = () => {
    signalGroup('SIGTERM')
    forceKillTimer ??= setTimeout(() => signalGroup('SIGKILL'), STOP_GRACE_MS)
    forceKillTimer.unref?.()
  }

  const onAbort = () => {
    cancelled = true
    stop()
  }

  const timeoutTimer = setTimeout(() => {
    timedOut = true
    stop()
  }, timeoutSeconds * 1000)
  timeoutTimer.unref?.()

  if (signal.aborted) {
    onAbort()
  } else {
    signal.addEventListener('abort', onAbort, { once: true })
  }

  child.stdout?.on('data', (chunk: Buffer | string) => {
    stdout = capOutput(stdout + String(chunk))
  })
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderr = capOutput(stderr + String(chunk))
  })
  child.on('error', () => finish(null))
  child.on('exit', (code) => finish(code))

  const exitCode = await promise
  clearTimeout(timeoutTimer)
  clearTimeout(forceKillTimer)
  signal.removeEventListener('abort', onAbort)
  // Background children survive the shell and would keep writing into the snapshot.
  await forceTerminateProcessTree(child)
  releaseWatchdog()
  child.stdout?.destroy()
  child.stderr?.destroy()
  return { exitCode, timedOut, cancelled, stdout, stderr }
}
