// Ends the programs of a delegation that nobody has seen end yet, and records what can be proven.

import { delegatedPeerKey } from '../../../shared/delegation/delegated-task'
import type { DelegationHostPorts } from './delegated-task-run'
import type { DelegationLedger, LedgerRoot } from './delegation-ledger'

/** Whether every program of the delegation is proven gone, or never started. */
export async function endDelegatedPrograms(
  { engine, hasExited, sessionCost }: DelegationHostPorts,
  ledger: DelegationLedger,
  root: LedgerRoot
): Promise<boolean> {
  let areGone = true
  const children = ledger.view(root)?.children ?? []
  for (const child of children.filter(({ proof }) => proof === null)) {
    const session = engine.ports.store
      .listRecords()
      .find(({ peerOf }) => peerOf?.peerKey === delegatedPeerKey(child.id))
    if (session) {
      await engine.registry.retire(session.sessionId)
    }
    const usd = session ? await sessionCost(session.sessionId).catch(() => null) : null
    const proof = !session ? 'not-sent' : (await hasExited(session.sessionId)) ? 'exited' : null
    areGone &&= proof !== null
    ledger.ended(root, child.id, {
      outcome: child.outcome === 'unknown' ? 'failed' : (child.outcome ?? 'failed'),
      proof,
      costMicros: usd === null ? null : Math.round(usd * 1_000_000)
    })
  }
  return areGone
}
