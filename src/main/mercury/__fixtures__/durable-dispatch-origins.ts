import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  mercuryDispatchOrigins,
  type MercuryDispatchOrigin,
  type MercuryOriginProfile
} from '../mercury-dispatch-origins'
import { MercurySpendLedger } from '../mercury-spend-ledger'

export type DurableDispatchOrigins = {
  /** Who a message was marked as sent by, claimed once the way the Mercury adapter claims it. */
  claim(sessionId: string, messageId: string, text: string): MercuryDispatchOrigin | null
  close(): void
}

/** Binds the process's send marks to a fresh spending record, as the Mercury adapter's host does. */
export function bindDurableDispatchOrigins(
  profile: MercuryOriginProfile = { profileKey: 'test-profile', storeGeneration: 0 }
): DurableDispatchOrigins {
  const directory = mkdtempSync(join(tmpdir(), 'mercury-dispatch-origins-'))
  const ledger = new MercurySpendLedger({ directory })
  ledger.heartbeat()
  mercuryDispatchOrigins.bind({ store: () => ledger.origins, profileOf: () => profile })
  return {
    claim: (sessionId, messageId, text) => {
      const claimed = mercuryDispatchOrigins.claim({
        sessionId,
        dispatchId: messageId,
        candidates: [messageId],
        text,
        profile
      })
      return claimed.ok ? claimed.origin : null
    },
    close: () => {
      mercuryDispatchOrigins.bind(null)
      ledger.release()
      rmSync(directory, { recursive: true, force: true })
    }
  }
}
