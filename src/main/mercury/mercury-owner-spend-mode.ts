import { isRecord } from './mercury-owner-control'
import { MERCURY_SPEND_GRANT_CONTRACT } from './mercury-spend-attribution'

/** Whether the owner names the admission behind every model call, so limits are hard. */
export type MercuryOwnerSpendMode = 'hard' | 'none'

/** An owner that lists the spend-grant contract must run it in hard mode, since Quirky always
 *  configures the relay. Returns null for anything partial or unknown, which the caller refuses
 *  rather than reading as no metering. */
export function readMercuryOwnerSpendMode(
  capabilities: unknown[],
  budget: unknown
): MercuryOwnerSpendMode | null {
  if (!capabilities.includes(MERCURY_SPEND_GRANT_CONTRACT)) {
    return 'none'
  }
  const versions = isRecord(budget) ? budget.supported_versions : null
  if (
    !isRecord(budget) ||
    budget.contract !== MERCURY_SPEND_GRANT_CONTRACT ||
    budget.mode !== 'hard' ||
    !Array.isArray(versions) ||
    !versions.includes(1)
  ) {
    return null
  }
  return 'hard'
}
