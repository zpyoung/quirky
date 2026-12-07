import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedPeer } from '../../../shared/consult/consult-saved-peer'
import { createConsultService, type HostConsultService } from './consult-service'
import {
  createConsultRig,
  flush,
  LEAD,
  parkPeerTurn,
  replied,
  type ConsultRig
} from './consult-service.test-support'
import { answerHostQuestion } from './host-question-prompts'

let rig: ConsultRig
let service: HostConsultService

vi.mock('./peer-turn-runner', () => ({
  runPeerTurn: (...args: Parameters<ReturnType<typeof parkPeerTurn>>) =>
    parkPeerTurn(() => rig)(...args)
}))

const peer = (name: string): SavedPeer => ({
  id: `${name}-id`,
  name,
  agent: 'omp',
  model: `${name}-1`,
  effort: null,
  color: null
})

const lead = { kind: 'agent' as const, sessionId: LEAD }
let operation = 0

async function consult(names: string[]) {
  operation += 1
  const started = await service.start(
    {
      envelope: {
        sessionId: LEAD,
        clientOperationId: `op-${operation}`,
        expectedRuntimeFence: 1,
        payloadFingerprint: ''
      },
      leadSessionId: LEAD,
      peers: names.map((name) => ({ kind: 'name' as const, name })),
      brief: `brief for ${names.join(' and ')}`
    },
    lead
  )
  if (!started.ok) {
    throw new Error(started.reason)
  }
  await flush()
  return started.consultId
}

function budgetQuestion() {
  return rig.leadJournal.items().find((item) => item.body.kind === 'question')
}

beforeEach(async () => {
  rig = createConsultRig({
    savedPeers: [peer('neon'), peer('fable'), peer('sol'), peer('vega')],
    budget: 3
  })
  service = createConsultService(rig.ports)
  rig.setRunningLeadTurn('lead-turn-item')
  await rig.ownerMessage('Fix the reattach quarantine.')
})

describe('the consult budget (SC-10)', () => {
  it('lets the lead consult up to the cap per owner message, then asks before the next', async () => {
    rig.addRecord(LEAD, { options: { model: 'opus' } })
    await consult(['neon', 'fable'])
    await consult(['sol'])
    expect(rig.created).toHaveLength(3)
    expect(budgetQuestion()).toBeUndefined()

    const consultId = await consult(['vega'])
    expect(rig.created).toHaveLength(3)
    expect(budgetQuestion()?.body).toMatchObject({
      kind: 'question',
      question: expect.stringMatching(
        /^Opus wants to consult again: vega\. Opus has used 3 of 3 consults for this message\. "/
      ),
      options: [
        { id: 'allow', label: 'Allow once' },
        { id: 'continue-without', label: 'Continue without' }
      ]
    })
    // the question belongs to the lead turn that asked
    expect(budgetQuestion()?.turnScope).toEqual({ kind: 'turn', turnItemId: 'lead-turn-item' })
    await expect(service.wait({ consultId, chunkMs: 5 }, lead)).resolves.toMatchObject({
      status: 'pending'
    })
  })

  it('blocks a whole fan-out that would pass the cap, and Allow all runs every peer', async () => {
    await consult(['neon', 'fable'])
    const consultId = await consult(['sol', 'vega'])
    expect(rig.created).toHaveLength(2)
    expect(budgetQuestion()?.body).toMatchObject({
      question: expect.stringContaining('Claude has used 2 of 3 consults for this message.'),
      options: [{ id: 'allow', label: 'Allow all' }, { id: 'continue-without' }]
    })
    expect(answerHostQuestion(LEAD, budgetQuestion()?.itemId ?? '', 'allow')).toBe(true)
    await flush()
    expect(rig.created).toHaveLength(4)
    rig.answer('peer-3', replied('sol'))
    rig.answer('peer-4', replied('vega'))
    await expect(service.wait({ consultId, chunkMs: 1_000 }, lead)).resolves.toMatchObject({
      status: 'done'
    })
  })

  it('tells the lead the consult was declined after Continue without', async () => {
    await consult(['neon', 'fable', 'sol'])
    const consultId = await consult(['vega'])
    answerHostQuestion(LEAD, budgetQuestion()?.itemId ?? '', 'continue-without')
    await flush()
    expect(rig.created).toHaveLength(3)
    await expect(service.wait({ consultId, chunkMs: 5 }, lead)).resolves.toEqual({
      ok: true,
      status: 'declined',
      consultId,
      reason: 'budget-declined'
    })
  })

  it('reads a Stop of the lead turn as Continue without and dismisses the question', async () => {
    await consult(['neon', 'fable', 'sol'])
    const consultId = await consult(['vega'])
    rig.completeLeadTurn('cancellation')
    await flush()
    await expect(service.wait({ consultId, chunkMs: 5 }, lead)).resolves.toMatchObject({
      status: 'declined'
    })
    const question = budgetQuestion()?.body
    expect(question?.kind === 'question' && question.resolution.state).toBe('cancelled')
  })

  it('starts a new count at the next owner message, such as an interjection', async () => {
    await consult(['neon', 'fable', 'sol'])
    await rig.ownerMessage('Assume up to 40 worktrees per repo.')
    await consult(['vega'])
    expect(budgetQuestion()).toBeUndefined()
    expect(rig.created).toHaveLength(4)
  })

  it('never counts an agent-sent message as the owner’s', async () => {
    await consult(['neon', 'fable', 'sol'])
    await rig.leadJournal.appendItem(
      { provider: 'quirky', clientMessageId: 'agent-mail' },
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'mail' }],
        from: { kind: 'agent', senders: [], orchestration: null }
      },
      { fence: 1, turnScope: { kind: 'thread' } }
    )
    await consult(['vega'])
    expect(budgetQuestion()).toBeDefined()
  })

  it('charges a consult to the owner message that was newest when it started', async () => {
    await consult(['neon', 'fable', 'sol'])
    await rig.ownerMessage('next owner message')
    // the three earlier peers finish after the new owner message: nothing is charged to it
    rig.answer('peer-1', replied('a'))
    rig.answer('peer-2', replied('b'))
    rig.answer('peer-3', replied('c'))
    await flush()
    await consult(['vega'])
    expect(budgetQuestion()).toBeUndefined()
  })
})
