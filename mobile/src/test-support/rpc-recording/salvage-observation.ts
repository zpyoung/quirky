/** The mounted module whose reply classification carries the salvage report. */
const SALVAGE_REPORTING_MODULE = 'mobile/src/transport/rpc-operation-reply.ts'
const CLASSIFY = 'classifyRpcReply'

/** What one checked read dropped to stay compatible. */
type SalvageReport = { droppedPaths: readonly string[]; droppedCount: number }
type ClassifiedReply = { variant?: string; salvage?: SalvageReport }
type Classify = (
  operation: { name?: string; method?: string },
  response: unknown
) => ClassifiedReply

let sink: ((name: string, value: unknown) => void) | null = null

/** Module-level because the product module loads once per adapter module. */
export function bindSalvageObserver(effect: (name: string, value: unknown) => void): void {
  sink = effect
}

/** Records what a checked read dropped as a `reply-salvage` effect. */
export function observeSalvagedReads(file: string, module: Record<string, unknown>): void {
  if (!file.endsWith(SALVAGE_REPORTING_MODULE)) {
    return
  }
  const classify = module[CLASSIFY]
  if (typeof classify !== 'function') {
    throw new Error(`${SALVAGE_REPORTING_MODULE} no longer exports ${CLASSIFY}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the export was just checked to be callable, and the wrapper passes its arguments through untouched.
  const classified = classify as Classify
  module[CLASSIFY] = (operation: { name?: string; method?: string }, response: unknown) => {
    const outcome = classified(operation, response)
    const salvage = outcome.salvage
    if (sink && salvage && salvage.droppedCount > 0) {
      sink('reply-salvage', {
        operation: operation.name,
        method: operation.method,
        variant: outcome.variant,
        droppedPaths: salvage.droppedPaths,
        droppedCount: salvage.droppedCount
      })
    }
    return outcome
  }
}
