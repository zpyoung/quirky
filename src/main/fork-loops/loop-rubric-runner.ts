import { randomBytes } from 'node:crypto'
import type { LoopCallGrant, LoopCallUsage } from './loop-call-meter'
import {
  DEFAULT_EVALUATOR_MODEL,
  EVALUATOR_TIMEOUT_MS,
  evaluatorArgs,
  type LoopEvaluatorBinary,
  type LoopEvaluatorCli,
  type LoopEvaluatorReply
} from './loop-evaluator'

/** What ran, named as it was asked for: the alias can start serving another model unannounced. */
export const RUBRIC_ASSESSOR_MODEL = DEFAULT_EVALUATOR_MODEL
export const RUBRIC_CALL_ABORTED = 'assessor-aborted'

type RubricCallFailure = 'assessor-failed' | 'assessor-unparseable' | typeof RUBRIC_CALL_ABORTED

/** `answers` is null when the call gave no usable reply; `failure` then says why. */
export type RubricCallResult = {
  answers: Record<string, unknown> | null
  failure: RubricCallFailure | null
  usage: LoopCallUsage
  /** The model the CLI says it served; null when it doesn't say. */
  model: string | null
}

const NOTHING_SENT: LoopCallUsage = { costUsd: 0, quality: 'reported' }
const NOT_REPORTED: LoopCallUsage = { costUsd: null, quality: 'unavailable' }

/** Settles a paid call that was never launched. */
export function reportNothingSent(grant: LoopCallGrant): void {
  grant.report(NOTHING_SENT)
}

/** Asks the assessor once, without tools, and reports what it cost however it ends. */
export async function askRubricAssessor(args: {
  cli: LoopEvaluatorCli
  binary: LoopEvaluatorBinary
  buildPrompt(nonce: string): string
  /** What to keep of the reply; null when it can't be read. */
  readAnswers(reply: string, nonce: string): Record<string, unknown> | null
  grant: LoopCallGrant
  signal: AbortSignal
  model?: string
}): Promise<RubricCallResult> {
  const { cli, binary, grant, signal } = args
  if (signal.aborted) {
    reportNothingSent(grant)
    return { answers: null, failure: RUBRIC_CALL_ABORTED, usage: NOTHING_SENT, model: null }
  }
  const nonce = randomBytes(12).toString('hex')
  let reply: LoopEvaluatorReply
  try {
    reply = await cli.run({
      binary,
      args: evaluatorArgs(binary, {
        outputFormat: 'json',
        maxCostUsd: grant.maxCostUsd,
        leavesNoSession: true,
        model: args.model ?? RUBRIC_ASSESSOR_MODEL
      }),
      input: args.buildPrompt(nonce),
      timeoutMs: EVALUATOR_TIMEOUT_MS,
      signal,
      jsonResult: true
    })
  } catch {
    reply = { ok: false, error: `${binary} could not be run` }
  }
  const usage = reply.usage ?? NOT_REPORTED
  grant.report(usage)
  const answers = reply.ok && !signal.aborted ? args.readAnswers(reply.stdout, nonce) : null
  return {
    answers,
    failure: signal.aborted
      ? RUBRIC_CALL_ABORTED
      : !reply.ok
        ? 'assessor-failed'
        : answers === null
          ? 'assessor-unparseable'
          : null,
    usage,
    model: reply.model ?? null
  }
}
