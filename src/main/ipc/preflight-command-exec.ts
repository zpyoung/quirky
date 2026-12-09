import { execFile } from 'node:child_process'
import path from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { getSystemCliInstallDirectories } from '../../shared/system-cli-install-dirs'
import { runProcess } from '@quirky/process-host'
import {
  beginLocalCommandSelection,
  isCommandOnLocalPath,
  listLocalCommandPaths
} from './command-path-resolver'
import { buildLocalPreflightEnv } from './preflight-local-env'
import { withConfiguredProxyEnv } from '../network/configured-proxy-child-env'

const execFileAsync = promisify(execFile)
export const PREFLIGHT_COMMAND_TIMEOUT_MS = 5000

export type PreflightCommandResult = { stdout: string; stderr: string }

async function withPreflightTimeout<T>(
  command: string,
  commandPromise: Promise<T>,
  timeoutMs = PREFLIGHT_COMMAND_TIMEOUT_MS
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      commandPromise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          const error = Object.assign(new Error(`Timed out running ${command}`), {
            code: 'ETIMEDOUT'
          })
          reject(error)
        }, timeoutMs)
        if (typeof timeout.unref === 'function') {
          timeout.unref()
        }
      })
    ])
  } finally {
    if (timeout) {
      clearTimeout(timeout)
    }
  }
}

/** Rejects on non-zero exit, spawn failure, or timeout — it never reports
 *  "absent" as a value. A caller that collapses that rejection into `false`
 *  makes "not installed" and "could not run it" the same answer; see
 *  docs/reference/wsl-probe-failure-semantics.md before doing so. */
export async function execLocalPreflightCommandOrThrow(
  command: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv
    extraEnv?: Record<string, string>
    timeoutMs?: number
    terminationBarrier?: boolean
    // For probes that call a network API (e.g. `gh`/`glab auth status`), which need the Settings proxy.
    configuredProxy?: boolean
  } = {}
): Promise<PreflightCommandResult> {
  const defaultEnv = options.env ?? buildLocalPreflightEnv()
  const baseEnv = options.extraEnv
    ? { ...(defaultEnv ?? process.env), ...options.extraEnv }
    : defaultEnv
  const env = options.configuredProxy ? withConfiguredProxyEnv(baseEnv) : baseEnv
  const timeoutMs = options.timeoutMs ?? PREFLIGHT_COMMAND_TIMEOUT_MS
  // Node cannot execFile a batch shim; the shared runner handles its argv safely.
  if (
    options.terminationBarrier ||
    (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command))
  ) {
    const pending = runProcess({
      program: command,
      args,
      env,
      timeoutMs,
      ...(options.terminationBarrier ? { terminationBarrier: true } : {})
    })
    const result = options.terminationBarrier
      ? await pending
      : await withPreflightTimeout(command, pending, timeoutMs)
    if (result.timedOut || result.outputTruncated || result.code !== 0) {
      throw Object.assign(new Error(`Failed running ${command}`), {
        ...result,
        code: result.timedOut ? 'ETIMEDOUT' : result.code
      })
    }
    return { stdout: result.stdout, stderr: result.stderr }
  }
  const commandPromise = execFileAsync(command, args, {
    encoding: 'utf-8',
    timeout: timeoutMs,
    // Preflight probes console-subsystem binaries (git, gh, node); without this
    // each one flashes a console and steals foreground on Windows (#10488).
    windowsHide: true,
    ...(env ? { env } : {})
  })

  return withPreflightTimeout(command, commandPromise, timeoutMs)
}

const PREFLIGHT_LOCAL_PROBE_LIMIT = 4

export type LocalCommandProbe =
  | { status: 'available'; binary: string }
  | { status: 'absent' }
  | { status: 'exec_failed' | 'timeout' | 'limit_reached'; binary: string }

function probeTimedOut(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  return (
    ('killed' in error && error.killed === true) || ('code' in error && error.code === 'ETIMEDOUT')
  )
}

async function localProbeCandidates(
  command: string,
  env: NodeJS.ProcessEnv | undefined
): Promise<string[]> {
  const isWin = process.platform === 'win32'
  const probeEnv = env ?? process.env
  // Keep relative PATH entries in their original position, as execFile does.
  const absoluteEnv = isWin
    ? probeEnv
    : {
        ...probeEnv,
        PATH: (probeEnv.PATH ?? '')
          .split(path.delimiter)
          .map((dir) => path.resolve(dir))
          .join(path.delimiter)
      }
  const maxResults = PREFLIGHT_LOCAL_PROBE_LIMIT + 1
  const paths = await listLocalCommandPaths(command, { env: absoluteEnv, maxResults })
  const installPaths =
    isWin || paths.length >= maxResults
      ? []
      : await listLocalCommandPaths(command, {
          env: {
            PATH: getSystemCliInstallDirectories(process.platform, homedir()).join(path.delimiter)
          },
          maxResults
        })
  return [...new Set([...paths, ...installPaths])]
}

/** Try only version probes; authentication must stay on the selected binary. */
export async function findRunnableLocalCommand(command: string): Promise<LocalCommandProbe> {
  const publishSelection = beginLocalCommandSelection(command)
  const result = await probeRunnableLocalCommand(command)
  await publishSelection(result.status === 'available' ? result.binary : null)
  return result
}

async function probeRunnableLocalCommand(command: string): Promise<LocalCommandProbe> {
  const env = buildLocalPreflightEnv()
  const explicit = command.includes('/') || (process.platform === 'win32' && command.includes('\\'))
  // An explicit path is the user's selection, even when it cannot run.
  const candidates = explicit ? [] : await localProbeCandidates(command, env)
  const probes = candidates.length ? candidates.slice(0, PREFLIGHT_LOCAL_PROBE_LIMIT) : [command]
  const deadline = Date.now() + PREFLIGHT_COMMAND_TIMEOUT_MS
  let recoveryDeadline: number | undefined
  let timedOutBinary: string | undefined
  for (const [index, binary] of probes.entries()) {
    const remainingMs = (recoveryDeadline ?? deadline) - Date.now()
    if (remainingMs <= 0) {
      return { status: 'timeout', binary }
    }
    // Healthy CLIs keep their full budget; only timeout recovery divides a second budget.
    const timeoutMs = recoveryDeadline
      ? Math.max(1, Math.floor(remainingMs / (probes.length - index)))
      : remainingMs
    try {
      await execLocalPreflightCommandOrThrow(binary, ['--version'], {
        env,
        timeoutMs,
        ...(probes.length > 1 ? { terminationBarrier: true } : {})
      })
      return { status: 'available', binary }
    } catch (error) {
      if (probeTimedOut(error)) {
        timedOutBinary = binary
        recoveryDeadline ??= Date.now() + PREFLIGHT_COMMAND_TIMEOUT_MS
        continue
      }
      if (
        candidates.length === 0 &&
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT' &&
        !(await isCommandOnLocalPath(explicit ? path.resolve(command) : command, { env }))
      ) {
        return { status: 'absent' }
      }
    }
  }
  if (timedOutBinary) {
    return { status: 'timeout', binary: timedOutBinary }
  }
  return {
    status: candidates.length > PREFLIGHT_LOCAL_PROBE_LIMIT ? 'limit_reached' : 'exec_failed',
    binary: probes.at(-1) ?? command
  }
}

export async function isCommandOnPath(command: string): Promise<boolean> {
  // Why (#9297): resolve against PATH with fs instead of spawning one
  // where/which subprocess per probe — privilege-management software gates
  // each spawn and stalls startup. buildLocalPreflightEnv() supplies the same
  // registry-merged PATH the child process previously saw (undefined = posix
  // process.env), so the found/not-found result is identical.
  return isCommandOnLocalPath(command, { env: buildLocalPreflightEnv() })
}
