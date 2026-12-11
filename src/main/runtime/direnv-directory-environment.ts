import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../native-chat/agent-session-wire/structured-agent-session-logger'

/** What a folder's environment changes, as `direnv export json` states it: a value sets the
 *  variable, null unsets it. */
export type DirectoryEnvironmentDiff = Readonly<Record<string, string | null>>

/** The changes a chat launching in `directory` lays over `env`, the env it would otherwise
 *  start with; null when the folder changes nothing. Never rejects. */
export type DirectoryEnvironmentResolver = (
  directory: string,
  env: Record<string, string>
) => Promise<DirectoryEnvironmentDiff | null>

const DIRENV_TIMEOUT_MS = 3_000
const LOG_SCOPE = 'direnv-directory-environment'

/** `env` with `diff` laid over it; `env` itself when there is no diff. */
export function applyDirectoryEnvironment(
  env: Record<string, string>,
  diff: DirectoryEnvironmentDiff | null
): Record<string, string> {
  if (!diff) {
    return env
  }
  const next = { ...env }
  for (const [key, value] of Object.entries(diff)) {
    if (value === null) {
      delete next[key]
    } else {
      next[key] = value
    }
  }
  return next
}

async function hasEnvrcAtOrAbove(directory: string): Promise<boolean> {
  for (let current = directory; ; current = dirname(current)) {
    try {
      await access(join(current, '.envrc'))
      return true
    } catch {
      // Keep walking: direnv loads the nearest .envrc in any ancestor.
    }
    if (dirname(current) === current) {
      return false
    }
  }
}

function parseDirenvExport(stdout: string): DirectoryEnvironmentDiff | null | 'malformed' {
  if (stdout.trim() === '') {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return 'malformed'
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return 'malformed'
  }
  const diff: Record<string, string | null> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string' && value !== null) {
      return 'malformed'
    }
    diff[key] = value
  }
  return diff
}

function isMissingProgram(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/**
 * The environment direnv gives `directory`, the same diff its shell hook applies in a terminal
 * there. Runs only `direnv export`, so an `.envrc` direnv has not allowed changes nothing. When
 * direnv is missing, refuses, fails or overruns its budget, the chat starts without the folder's
 * environment and a warning says why.
 */
export async function resolveDirenvEnvironment(input: {
  directory: string
  env: Record<string, string>
  logger: StructuredAgentSessionLogger
  timeoutMs?: number
}): Promise<DirectoryEnvironmentDiff | null> {
  const { directory, env } = input
  const logger = neverThrowingStructuredAgentSessionLogger(input.logger)
  // Why the gate: most folders have no .envrc, and a missing direnv only matters where one does.
  if (!(await hasEnvrcAtOrAbove(directory))) {
    return null
  }
  const fields = { scope: LOG_SCOPE, directory }
  let result: Awaited<ReturnType<typeof runProcess>>
  try {
    result = await runProcess({
      program: 'direnv',
      args: ['export', 'json'],
      cwd: directory,
      env,
      timeoutMs: input.timeoutMs ?? DIRENV_TIMEOUT_MS,
      // Why: an .envrc runs in a bash child that a timeout must not leave behind.
      terminationBarrier: true
    })
  } catch (error) {
    logger.warn(
      isMissingProgram(error)
        ? 'direnv is not installed; the agent starts without its folder .envrc'
        : 'direnv could not start; the agent starts without its folder .envrc',
      { ...fields, error }
    )
    return null
  }
  if (result.timedOut) {
    logger.warn('direnv export timed out; the agent starts without its folder .envrc', fields)
    return null
  }
  if (result.code !== 0) {
    logger.warn('direnv export failed; the agent starts without its folder .envrc', {
      ...fields,
      exitCode: result.code,
      stderr: result.stderr.trim()
    })
    return null
  }
  const diff = parseDirenvExport(result.stdout)
  if (diff === 'malformed') {
    logger.warn('direnv export printed something other than an environment', fields)
    return null
  }
  return diff
}
