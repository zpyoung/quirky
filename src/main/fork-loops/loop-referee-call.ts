import {
  consultReferee,
  type ProgressInput,
  type RefereeConsultation,
  type RefereeProvider
} from '../../packages/plugin-sdk/referee'
import type { LoopBudgetRefusal } from '../../shared/fork-loops/loop-budget-allocation'
import type { LoopCallMeter } from './loop-call-meter'

const PROVIDER_BOUNDS = { timeMs: 60_000, costUsd: 0.25 }
/** A provider that is told to stop gets this long to say what it had already spent. */
const LAST_WORD_MS = 1000

function rejectAfterAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const stop = (): void => {
      setTimeout(() => reject(new Error('The advice was called off')), LAST_WORD_MS)
    }
    if (signal.aborted) {
      stop()
    } else {
      signal.addEventListener('abort', stop, { once: true })
    }
  })
}

/**
 * Consults the rules, which cost nothing, or a provider that the loop's budget pays for. A call
 * that is cut short leaves its cost unknown, and one the budget refuses is never made.
 */
export async function consultLoopReferee({
  input,
  provider,
  attempt,
  meter,
  halt,
  accrue,
  now
}: {
  input: ProgressInput
  provider: RefereeProvider | undefined
  attempt: string
  meter: LoopCallMeter
  /** Aborts on a pause, a stop and on closing. */
  halt: AbortSignal
  /** Moves the loop's clock on. The meter charges the call's own time. */
  accrue(): void
  now(): number
}): Promise<RefereeConsultation> {
  if (!provider) {
    return consultReferee({ input, provider, bounds: PROVIDER_BOUNDS, now })
  }
  let refusal: LoopBudgetRefusal | null = null
  let payment: Promise<unknown> = Promise.resolve()
  const askPaid: RefereeProvider = async (request) => {
    const signal = AbortSignal.any([request.signal, halt])
    accrue()
    const call = meter.run(
      { kind: 'referee', signalId: attempt, timeoutMs: PROVIDER_BOUNDS.timeMs },
      async (grant) => {
        const maxUsd = Math.min(request.maxUsd, grant.maxCostUsd ?? request.maxUsd)
        const answer = await Promise.race([
          provider({ ...request, maxUsd, signal }),
          rejectAfterAbort(signal)
        ])
        const { costUsd } = answer
        if (costUsd !== null && Number.isFinite(costUsd) && costUsd >= 0) {
          grant.report({ costUsd, quality: 'reported' })
        }
        return answer
      }
    )
    payment = call.catch(() => undefined)
    const paid = await call
    if (!paid.ok) {
      refusal = paid.refusal
      throw new Error(`The budget refused the advice: ${paid.refusal}`)
    }
    return paid.value
  }
  const consultation = await consultReferee({
    input,
    provider: askPaid,
    bounds: PROVIDER_BOUNDS,
    now
  })
  // a call that ran out of time is given up before it is settled, and nothing may start until then
  await payment
  accrue()
  return refusal === null
    ? consultation
    : { ...consultation, problem: 'allowance_spent', cost: { ...consultation.cost, usd: 0 } }
}
