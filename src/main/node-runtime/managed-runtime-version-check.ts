import { basename } from 'node:path'
import { runProcess } from '@quirky/process-host'

const VALIDATE_TIMEOUT_MS = 60_000
const MAX_VERSION_OUTPUT_BYTES = 1_024

export class ManagedRuntimeVersionCheckError extends Error {}

/** Runs `<program> --version` without the person's credentials; rejects unless it answers `expected`. */
export async function requireRuntimeAnswersVersion(
  program: string,
  label: string,
  expected: string,
  answers: (stdout: string) => boolean,
  signal: AbortSignal
): Promise<void> {
  const command = `${basename(program)} --version`
  const result = await runProcess({
    program,
    args: ['--version'],
    timeoutMs: VALIDATE_TIMEOUT_MS,
    maxOutputBytes: MAX_VERSION_OUTPUT_BYTES,
    signal
  }).catch((error: unknown) => {
    signal.throwIfAborted()
    const code = error instanceof Error && 'code' in error ? error.code : null
    const reason = typeof code === 'string' ? ` (${code})` : ''
    throw new ManagedRuntimeVersionCheckError(`Could not run ${command}${reason}.`, {
      cause: error
    })
  })
  signal.throwIfAborted()
  if (result.timedOut) {
    throw new ManagedRuntimeVersionCheckError(`${command} timed out while checking ${label}.`)
  }
  if (result.code !== 0) {
    const reason = result.signal
      ? `was stopped by ${result.signal}`
      : result.code === null
        ? 'did not finish'
        : `exited with code ${result.code}`
    const output = result.stderr.trim() || result.stdout.trim()
    throw new ManagedRuntimeVersionCheckError(`${command} ${reason}.${output ? ` ${output}` : ''}`)
  }
  const answered = result.stdout.trim()
  if (!answers(answered)) {
    throw new ManagedRuntimeVersionCheckError(
      answered
        ? `${command} returned "${answered}"; expected ${expected}.`
        : `${command} returned no version; expected ${expected}.`
    )
  }
}
