import { createHash } from 'node:crypto'

/**
 * The host operation id one attempt of a delivery goes out under. The host ledger takes only
 * `<13-digit ms>-<32 hex>` ids minted within a day and replays a refused one, so the timestamp is
 * the attempt's and the 32-hex identity is the delivery's: every attempt is the same effect to
 * Mercury, whose submission id derives from that identity.
 */
export function botDeliveryOperationId(submissionId: string, attemptAt: number): string {
  const identity = createHash('sha256').update(submissionId).digest('hex').slice(0, 32)
  return `${String(Math.max(0, Math.trunc(attemptAt))).padStart(13, '0')}-${identity}`
}
