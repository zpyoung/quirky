import type { MercuryRuntimeFeatures } from './mercury-runtime-capabilities'
import { MERCURY_SPEND_GRANT_CONTRACT } from './mercury-spend-attribution'

/** Whether the owner names the admission behind every model call, so limits are hard. */
export type MercuryOwnerSpendMode = 'hard' | 'none'

/** Hard only when the owner's negotiated runtime agrees it enforces grants in hard mode. An owner
 *  in mode off meters nothing, so it runs like one without the contract: no unattended turn and no
 *  hard limit. Returns null when the owner advertised the contract but described it inconsistently,
 *  which the caller refuses rather than reading as no metering. */
export function readMercuryOwnerSpendMode(
  runtime: MercuryRuntimeFeatures
): MercuryOwnerSpendMode | null {
  if (runtime.ignored.includes(MERCURY_SPEND_GRANT_CONTRACT)) {
    return null
  }
  return runtime.spendBudget?.mode === 'hard' ? 'hard' : 'none'
}
