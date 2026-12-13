import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AvatarDatabase } from '../../avatar/avatar-database'
import { AvatarHold } from '../../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../../avatar/avatar-hold-persistence'
import { createAvatarStores } from '../../avatar/avatar-stores'
import { NeedsYouLedger } from '../../needs-you/needs-you-ledger'
import { WorkflowAttention } from './workflow-attention'
import { hotBugs, workflowHarness, type WorkflowHarness } from './workflow-engine-fixtures'

function newLedger(): NeedsYouLedger {
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const persistence = createInboxStoreHoldPersistence(stores.inbox)
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver: async () => true,
    hasReceipt: () => false,
    warn: () => {}
  })
  hold.start()
  return new NeedsYouLedger({ hold, persistence, hostId: 'local' })
}

describe('attention follows the engine passes', () => {
  let ledger: NeedsYouLedger
  let h: WorkflowHarness

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    ledger = newLedger()
    h = workflowHarness({ bind: false })
  })
  afterEach(() => {
    ledger.dispose()
    vi.useRealTimers()
  })

  it('clears the update of a recovered stuck pipeline after a pass no issue write started', async () => {
    const attention = new WorkflowAttention({
      hostId: 'local',
      ledger: () => ledger,
      delivery: () => null,
      dispatchMobile: () => {},
      stepNeedsAttention: (runId, stepId) =>
        Boolean(
          h.store
            .connection()
            .prepare('SELECT needs_attention FROM workflow_steps WHERE run_id = ? AND step_id = ?')
            .get(runId, stepId)?.needs_attention
        ),
      now: () => 1_800_000_000_000,
      warn: () => {}
    })
    h.engine.bindPorts({ ...h.ports, attention })
    h.engine.setOnPassed(() => attention.reconcileNeedsAttention())
    h.saveWorkflow(hotBugs({ approval: 'auto' }))
    const issue = await h.fileIssue('Stuck', { priority: 'urgent' })
    await h.settle()
    const run = h.runOf(issue.id)

    h.endWork(run.id, { state: 'running', attention: 'the orchestrator is unresponsive' })
    await h.settle()
    expect(ledger.snapshot()).toHaveLength(1)

    h.endWork(run.id, { state: 'running', attention: null })
    await h.settle()

    expect(h.detail(run.id).needsAttention).toBeNull()
    expect(ledger.snapshot()).toEqual([])
  })
})
