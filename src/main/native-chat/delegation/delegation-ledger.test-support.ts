// Acts the lifecycle stories out on the host's own record, with no agent behind it.

import type {
  LifecycleChild,
  LifecycleMapping
} from '../../../shared/delegation/delegation-lifecycle-stories'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import { DelegationLedger, type LedgerRoot } from './delegation-ledger'

const ROOT: LedgerRoot = { id: 'delegation-1', projectKey: 'folder:folder-1' }
const BUDGET_MICROS = 1_000_000
const COST = { micros: 1, quality: 'reported' } as const

export function ledgerLifecycle(database: JournalHostDatabase): LifecycleMapping {
  let now = 1_800_000_000_000
  const ledger = new DelegationLedger(
    () => database,
    () => (now += 1)
  )
  let started: readonly LifecycleChild[] = []
  const run = (): void => {
    for (const { name } of started) {
      ledger.dispatch(ROOT, name)
      ledger.working(ROOT, name, `session-${name}`)
    }
  }
  const view = () => ledger.view(ROOT)
  return {
    async start(children, { asksFirst }) {
      started = children
      ledger.open(
        ROOT,
        { sessionId: 'lead', hostId: 'local' },
        children.map(({ name, role, reviews = false }) => ({
          id: name,
          role,
          reviews,
          workspaceId: 'folder-1',
          writes: false,
          budgetMicros: BUDGET_MICROS
        }))
      )
      if (!asksFirst) {
        run()
      }
    },
    allow: async () => run(),
    async end(child, outcome) {
      ledger.ended(ROOT, child, { outcome, proof: 'exited', cost: COST })
    },
    async cancel() {
      for (const { childId } of ledger.cancel(ROOT).pendingStops) {
        ledger.ended(ROOT, childId, { outcome: 'cancelled', proof: 'exited', cost: COST })
      }
    },
    deliver: async () => ledger.delivered(ROOT),
    view: async () => view(),
    nameOf: (childId) => childId
  }
}
