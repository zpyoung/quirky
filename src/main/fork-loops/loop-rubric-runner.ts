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
import { CONTROL_PICTURE_QUESTION, drawControlPicture } from './loop-rubric-control-picture'
import type { RubricPicture } from './loop-rubric-picture'
import { parseRubricAnswers } from './loop-rubric-prompt'

/** What ran, named as it was asked for: the alias can start serving another model unannounced. */
export const RUBRIC_ASSESSOR_MODEL = DEFAULT_EVALUATOR_MODEL

/** In plan mode Claude's CLI runs the alias `haiku` on Sonnet, so that alias is asked without it. */
export function assessorPermissionMode(model: string): 'plan' | 'dontAsk' {
  return model === 'haiku' ? 'dontAsk' : 'plan'
}

export const RUBRIC_CALL_ABORTED = 'assessor-aborted'
/** It answered, but not every picture reached it, or it could not say what the control one shows. */
export const RUBRIC_PICTURES_MISSED = 'assessor-missed-pictures'

type RubricCallFailure =
  | 'assessor-failed'
  | 'assessor-unparseable'
  | typeof RUBRIC_CALL_ABORTED
  | typeof RUBRIC_PICTURES_MISSED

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

/** One streamed user message: the pictures in order, then the whole prompt. */
function pictureMessage(pictures: readonly RubricPicture[], prompt: string): string {
  const content = [
    ...pictures.map(({ mediaType, data }) => ({
      type: 'image',
      source: { type: 'base64', media_type: mediaType, data }
    })),
    { type: 'text', text: prompt }
  ]
  return `${JSON.stringify({
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null
  })}\n`
}

/** Asks the assessor once, without tools, and reports what it cost however it ends. */
export async function askRubricAssessor(args: {
  cli: LoopEvaluatorCli
  binary: LoopEvaluatorBinary
  buildPrompt(nonce: string): string
  /** In the order the prompt numbers them. */
  pictures?: readonly RubricPicture[]
  /** What to keep of the reply; null when it can't be read. */
  readAnswers(reply: string, nonce: string): Record<string, unknown> | null
  grant: LoopCallGrant
  signal: AbortSignal
  model?: string
}): Promise<RubricCallResult> {
  const { cli, binary, grant, signal, pictures = [] } = args
  // the default alias is Claude's; a Codex judge without a named model uses its configured default
  const model = args.model ?? (binary === 'claude' ? RUBRIC_ASSESSOR_MODEL : undefined)
  if (signal.aborted) {
    reportNothingSent(grant)
    return { answers: null, failure: RUBRIC_CALL_ABORTED, usage: NOTHING_SENT, model: null }
  }
  const nonce = randomBytes(12).toString('hex')
  const control = pictures.length > 0 ? drawControlPicture() : null
  let reply: LoopEvaluatorReply
  try {
    const prompt = args.buildPrompt(nonce)
    reply = await cli.run({
      binary,
      args: evaluatorArgs(binary, {
        outputFormat: 'json',
        maxCostUsd: grant.maxCostUsd,
        leavesNoSession: true,
        ...(control ? { sendsPictures: true } : {}),
        model,
        permissionMode: assessorPermissionMode(model ?? RUBRIC_ASSESSOR_MODEL)
      }),
      input: control
        ? pictureMessage([...pictures, control.picture], `${prompt}\n\n${CONTROL_PICTURE_QUESTION}`)
        : prompt,
      timeoutMs: EVALUATOR_TIMEOUT_MS,
      signal,
      jsonResult: true,
      ...(control ? { sendsPictures: true } : {})
    })
  } catch {
    reply = { ok: false, error: `${binary} could not be run` }
  }
  const usage = reply.usage ?? NOT_REPORTED
  grant.report(usage)
  const failed = (failure: RubricCallFailure): RubricCallResult => ({
    answers: null,
    failure,
    usage,
    model: reply.model ?? null
  })
  if (signal.aborted) {
    return failed(RUBRIC_CALL_ABORTED)
  }
  if (!reply.ok) {
    return failed('assessor-failed')
  }
  // the control picture can arrive while another one was dropped, so all of them are counted
  if (control && reply.picturesShown !== pictures.length + 1) {
    return failed(RUBRIC_PICTURES_MISSED)
  }
  const answers = args.readAnswers(reply.stdout, nonce)
  if (answers === null) {
    return failed('assessor-unparseable')
  }
  if (control && !control.isSeenIn(parseRubricAnswers(reply.stdout, nonce) ?? {})) {
    return failed(RUBRIC_PICTURES_MISSED)
  }
  return { answers, failure: null, usage, model: reply.model ?? null }
}
