import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionPeerOf } from '../../../shared/consult/consult-peer-record'
import {
  debateRoundIdentity,
  peerCardIdentity
} from '../../../shared/consult/consult-journal-items'
import {
  createConsultRig,
  LEAD,
  parkPeerTurn,
  type ConsultRig
} from './consult-service.test-support'
import { createConsultService } from './consult-service'
import { settleConsultsAfterRestart } from './consult-restart-reconcile'

let rig: ConsultRig

vi.mock('./peer-turn-runner', () => ({
  runPeerTurn: (...args: Parameters<ReturnType<typeof parkPeerTurn>>) =>
    parkPeerTurn(() => rig)(...args)
}))

const PEER: AgentSessionPeerOf['peer'] = {
  name: 'neon',
  agent: 'omp',
  model: 'neon-2',
  effort: null,
  color: 'peer-1',
  harnessVersion: null
}

const THREAD = { fence: 1, turnScope: { kind: 'thread' as const } }

// what a process that ended mid-consult left in the lead's journal
async function journalFromBeforeTheRestart(peerKey = 'saved:neon-id'): Promise<void> {
  rig.addRecord('old-peer', {
    peerOf: {
      leadSessionId: LEAD,
      peerKey: 'saved:neon-id',
      peer: PEER,
      lastContextItemId: null,
      retiredAt: null
    }
  })
  await rig.leadJournal.appendItem(
    peerCardIdentity('old-consult', peerKey),
    {
      kind: 'peer-card',
      consultId: 'old-consult',
      peerSessionId: 'old-peer',
      peerKey,
      peer: PEER,
      askedBy: 'lead',
      brief: 'is it safe?',
      debate: null,
      state: 'running',
      activity: 'reading reattach.ts',
      reply: null,
      failure: null,
      usage: null,
      modelChangedFrom: null,
      startedAt: 1,
      finishedAt: null
    },
    THREAD
  )
  await rig.leadJournal.appendItem(
    { provider: 'quirky', clientMessageId: 'consult-budget:asked-consult' },
    {
      kind: 'question',
      question: 'Opus wants to consult again',
      options: [
        { id: 'allow', label: 'Allow once' },
        { id: 'continue-without', label: 'Continue without' }
      ],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    THREAD
  )
}

describe('settleConsultsAfterRestart', () => {
  it('fails a card left running as crashed, dismisses an orphaned budget question, and keeps live consults', async () => {
    rig = createConsultRig({
      savedPeers: [
        { id: 'neon-id', name: 'neon', agent: 'omp', model: 'neon-2', effort: null, color: null }
      ]
    })
    const service = createConsultService(rig.ports)
    await journalFromBeforeTheRestart()
    const live = await service.start(
      {
        envelope: {
          sessionId: LEAD,
          clientOperationId: 'op-live',
          expectedRuntimeFence: 1,
          payloadFingerprint: ''
        },
        leadSessionId: LEAD,
        peers: [{ kind: 'name', name: 'neon' }],
        brief: 'started after the restart'
      },
      { kind: 'agent', sessionId: LEAD }
    )
    expect(live).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(rig.pendingTurns).toHaveLength(1))
    rig.advance(500)

    await settleConsultsAfterRestart(service.engine)

    const byConsult = new Map(rig.cards().map((card) => [card.consultId, card]))
    expect(byConsult.get('old-consult')).toMatchObject({
      state: 'failed',
      activity: null,
      failure: { reason: 'crashed', detail: 'Quirky restarted.' },
      finishedAt: 1_500
    })
    expect(byConsult.get(live.ok ? live.consultId : '')?.state).toBe('running')
    const question = rig.leadJournal.items().find((item) => item.body.kind === 'question')?.body
    expect(question).toMatchObject({ resolution: { state: 'cancelled', selectedOptionId: null } })
  })
  it.each([
    ['a saved peer', 'saved:neon-id', 'saved:neon-id'],
    ['a delegated task', 'task:edit-1', undefined]
  ])('leaves the card of %s to retry only if it can run again', async (_who, peerKey, retried) => {
    rig = createConsultRig()
    const service = createConsultService(rig.ports)
    await journalFromBeforeTheRestart(peerKey)

    await settleConsultsAfterRestart(service.engine)

    const [card] = rig.cards()
    expect(card?.state).toBe('failed')
    expect(card?.peerKey).toBe(retried)
  })
  it('stops a debate no process drives and clears it from the lead record', async () => {
    rig = createConsultRig()
    const service = createConsultService(rig.ports)
    rig.addRecord(LEAD, {
      debate: {
        debateId: 'old-debate',
        peerKey: 'saved:neon-id',
        topic: 'caches',
        round: 2,
        rounds: 3,
        phase: 'peer-turn',
        wrapUp: false,
        startedAt: 1
      }
    })
    await rig.leadJournal.appendItem(
      debateRoundIdentity('old-debate', 2),
      {
        kind: 'debate-round',
        debateId: 'old-debate',
        peerName: 'neon',
        topic: 'caches',
        round: 2,
        rounds: 3,
        state: 'running',
        summaryItemId: null,
        decision: { state: 'unavailable', decisionId: null, reason: null }
      },
      THREAD
    )

    await settleConsultsAfterRestart(service.engine)

    expect(rig.debateRounds()).toEqual([expect.objectContaining({ round: 2, state: 'stopped' })])
    expect(rig.records.get(LEAD)?.debate).toBeUndefined()
  })
})
