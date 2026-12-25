import { newProcessSpendHolder, vanishedSpendHolders } from './mercury-spend-holder-process'
import { MercurySpendLedger } from './mercury-spend-ledger'

const HEARTBEAT_MS = 30_000

/** One user's share of the record; the last release in the process gives up the holder. */
export type MercurySpendHold = { ledger: MercurySpendLedger; release: () => void }

type HeldLedger = { ledger: MercurySpendLedger; heartbeat: NodeJS.Timeout; holds: number }

const heldByDirectory = new Map<string, HeldLedger>()

function openHeldLedger(directory: string): HeldLedger {
  const ledger = new MercurySpendLedger({ directory, holder: newProcessSpendHolder() })
  // every reservation fails closed while the record can't be written
  const report = (error: unknown): void =>
    console.warn('[mercury] the spending record is unavailable:', error)
  const beat = (): void => {
    try {
      ledger.heartbeat()
      const late = ledger.lateProcessHolders()
      if (late.length > 0) {
        void vanishedSpendHolders(late)
          .then(
            (gone) =>
              gone.size > 0 &&
              heldByDirectory.get(directory)?.ledger === ledger &&
              ledger.heartbeat(gone)
          )
          .catch(report)
      }
    } catch (error) {
      report(error)
    }
  }
  beat()
  const heartbeat = setInterval(beat, HEARTBEAT_MS)
  heartbeat.unref()
  return { ledger, heartbeat, holds: 0 }
}

/**
 * Shares one holder of a spending record between everything in this process that spends from it.
 * Two would each take the other for a vanished process after a sleep, and close its grants.
 */
export function holdMercurySpendLedger(directory: string): MercurySpendHold {
  const held = heldByDirectory.get(directory) ?? openHeldLedger(directory)
  heldByDirectory.set(directory, held)
  held.holds += 1
  let isReleased = false
  return {
    ledger: held.ledger,
    release: () => {
      if (isReleased) {
        return
      }
      isReleased = true
      held.holds -= 1
      if (held.holds > 0) {
        return
      }
      heldByDirectory.delete(directory)
      clearInterval(held.heartbeat)
      held.ledger.release()
    }
  }
}
