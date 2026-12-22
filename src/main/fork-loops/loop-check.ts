import type { AutomationPrecheckResult } from '../../shared/automations-types'
import type { CheckOutcome, LoopConfig } from '../../shared/fork-loops/loop-types'
import { PRECHECK_ABORTED_ERROR, runAutomationPrecheck } from './loop-precheck-runner'

export const LOOP_CHECK_DEFAULT_TIMEOUT_SECONDS = 300
export const LOOP_CHECK_MAX_TIMEOUT_SECONDS = 600
export const LOOP_CHECK_OUTPUT_TAIL_CHARS = 4000

export type LoopCheckTarget =
  | { type: 'local'; cwd: string }
  | { type: 'ssh'; cwd: string; connectionId: string }

export type LoopCheckDeps = {
  runPrecheck: (args: {
    precheck: { command: string; timeoutSeconds: number }
    target: LoopCheckTarget
    signal?: AbortSignal
  }) => Promise<AutomationPrecheckResult>
}

const defaultDeps: LoopCheckDeps = { runPrecheck: runAutomationPrecheck }

function clampTimeoutSeconds(value: number): number {
  if (!Number.isFinite(value) || value < 1) {
    return LOOP_CHECK_DEFAULT_TIMEOUT_SECONDS
  }
  return Math.min(Math.floor(value), LOOP_CHECK_MAX_TIMEOUT_SECONDS)
}

export const CHECK_ABORTED = PRECHECK_ABORTED_ERROR

function notRun(error: string): CheckOutcome {
  return {
    ran: false,
    pass: false,
    exitCode: null,
    timedOut: false,
    stdoutTail: '',
    stderrTail: '',
    durationMs: 0,
    error
  }
}

/**
 * Runs the loop's done-check on its execution host and reports the result as evidence. Never
 * throws: every failure becomes `error` on the outcome so the driver's decision stays total.
 */
export async function runLoopCheck(
  loop: { config: Pick<LoopConfig, 'done'> },
  target: LoopCheckTarget,
  deps: LoopCheckDeps = defaultDeps,
  signal?: AbortSignal
): Promise<CheckOutcome> {
  const check = loop.config.done.check
  if (!check) {
    return notRun('no-check-configured')
  }
  if (signal?.aborted) {
    return notRun(CHECK_ABORTED)
  }
  try {
    const result = await deps.runPrecheck({
      precheck: {
        command: check.command,
        timeoutSeconds: clampTimeoutSeconds(check.timeoutSeconds)
      },
      target,
      signal
    })
    if (signal?.aborted) {
      return notRun(CHECK_ABORTED)
    }
    const started = result.timedOut || result.exitCode !== null || result.error === null
    return {
      ran: started,
      pass: result.exitCode === 0 && !result.timedOut,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      stdoutTail: result.stdout.slice(-LOOP_CHECK_OUTPUT_TAIL_CHARS),
      stderrTail: result.stderr.slice(-LOOP_CHECK_OUTPUT_TAIL_CHARS),
      durationMs: result.durationMs,
      ...(result.error === null ? {} : { error: result.error })
    }
  } catch (error) {
    return notRun(error instanceof Error ? error.message : String(error))
  }
}
