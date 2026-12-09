import { afterEach, expect, it } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { checkRunMailbox } from './check-run'

const harness = createOrchestrationRpcHarness()
afterEach(() => harness.cleanup())

it('replays a ledger consumer batch until the ledger has committed it', async () => {
  const { db, runtime, activeRunId } = harness.setup()
  const run = db.getRun(activeRunId!)!
  const address = `run:${run.id}`
  const first = db.insertMessage({ from: 'worker', to: address, subject: 'first' })
  const check = (ack?: string) =>
    checkRunMailbox({
      params: { run: run.id, terminal: 'term_coord', ack },
      runtime,
      db,
      handle: 'term_coord',
      paneKey: harness.coordinatorPaneKey,
      callerSession: undefined,
      typeFilter: undefined,
      signal: undefined,
      legacyCoordinatorRunId: undefined,
      revalidateLegacyCoordinator: undefined,
      orchestrationCompatibilityEvidence: undefined,
      recordMutationReceipt: undefined,
      acknowledgeOnly: false,
      holdDeliveryUntilAcknowledged: true
    })

  expect(await check()).toMatchObject({
    deliveryAcknowledged: false,
    messages: [{ id: first.id }]
  })
  const held = db.getOutstandingMailboxDelivery(address)!
  const next = db.insertMessage({ from: 'worker', to: address, subject: 'next' })
  expect(await check()).toMatchObject({
    deliveryId: held.id,
    replayed: true,
    messages: [{ id: first.id }]
  })
  expect(await check(held.id)).toMatchObject({
    acknowledged: held.id,
    deliveryAcknowledged: false,
    messages: [{ id: next.id }]
  })
  expect(db.getMessageById(first.id)?.read).toBe(1)
  expect(db.getMessageById(next.id)?.read).toBe(0)
})
