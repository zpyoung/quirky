import { beforeEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import type { SavedPeer } from '../../../shared/consult/consult-saved-peer'
import { createConsultService, type HostConsultService } from './consult-service'
import {
  createConsultRig,
  flush,
  LEAD,
  parkPeerTurn,
  type ConsultRig
} from './consult-service.test-support'
import { createLeadReplacement } from './lead-replacement'

let rig: ConsultRig
let service: HostConsultService

vi.mock('./peer-turn-runner', () => ({
  runPeerTurn: (...args: Parameters<ReturnType<typeof parkPeerTurn>>) =>
    parkPeerTurn(() => rig)(...args)
}))

const REVIEWER: SavedPeer = {
  id: 'reviewer-id',
  name: 'reviewer',
  agent: 'omp',
  model: 'standin',
  effort: null,
  color: null
}

beforeEach(async () => {
  rig = createConsultRig({ savedPeers: [REVIEWER] })
  service = createConsultService(rig.ports)
  await rig.ownerMessage('Fix the timeout.')
  const started = await service.start(
    {
      envelope: {
        sessionId: LEAD,
        clientOperationId: 'op-1',
        expectedRuntimeFence: 1,
        payloadFingerprint: ''
      },
      leadSessionId: LEAD,
      peers: [{ kind: 'name', name: 'reviewer' }],
      brief: 'Is it safe?'
    },
    { kind: 'agent', sessionId: LEAD }
  )
  expect(started).toMatchObject({ ok: true })
  await flush()
})

it('stops what the lead waits for before it says that nothing works for it', async () => {
  const replacement = createLeadReplacement(service)
  expect([replacement.isWorking(LEAD), replacement.isClear(LEAD)]).toEqual([true, false])
  expect(await replacement.clear(LEAD)).toBe(true)
  expect([replacement.isWorking(LEAD), replacement.isClear(LEAD)]).toEqual([false, true])
  expect(rig.cards()).toMatchObject([{ state: 'incomplete', failure: { reason: 'stopped' } }])
})

it('counts the consults the request used for the chat that goes on with it, however often it is tried', async () => {
  const { carryBudget } = createLeadReplacement(service)
  await carryBudget(LEAD, { sessionId: 'next', messageId: 'first' })
  await carryBudget(LEAD, { sessionId: 'next', messageId: 'first' })
  expect(service.engine.budget.used('next', agentJournalSubmissionKey('first'))).toBe(1)
})
