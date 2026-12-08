import { runProcess } from '@quirky/process-host'

const VALIDATE_TIMEOUT_MS = 60_000

/** Runs `<program> --version` without the person's credentials; rejects unless it answers `expected`. */
export async function requireRuntimeAnswersVersion(
  program: string,
  label: string,
  expected: string,
  answers: (stdout: string) => boolean,
  signal: AbortSignal
): Promise<void> {
  const result = await runProcess({
    program,
    args: ['--version'],
    timeoutMs: VALIDATE_TIMEOUT_MS,
    signal
  })
  signal.throwIfAborted()
  if (result.timedOut) {
    throw new Error(`${label} did not answer`)
  }
  if (result.code !== 0) {
    throw new Error(`${label} exited with code ${result.code}: ${result.stderr.trim()}`)
  }
  const answered = result.stdout.trim()
  if (!answers(answered)) {
    throw new Error(`${label} answered "${answered}", not ${expected}`)
  }
}
