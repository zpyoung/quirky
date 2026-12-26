import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedPeer } from '../../../shared/consult/consult-saved-peer'
import {
  createConsultRig,
  failed,
  flush,
  LEAD,
  parkPeerTurn,
  replied,
  location,
  type ConsultRig
} from './consult-service.test-support'
import { createConsultService, type HostConsultService } from './consult-service'
import { CONSULT_SETTLED_GRACE_MS } from './consult-model'
import { refuseUnclassified } from '../../../shared/agent-session-wire-refusals'
import { attachConsultContext, forgetConsultLeadDelivery } from './consult-lead-delivery'

let rig: ConsultRig
let service: HostConsultService

vi.mock('./peer-turn-runner', () => ({
  runPeerTurn: (...args: Parameters<ReturnType<typeof parkPeerTurn>>) =>
    parkPeerTurn(() => rig)(...args)
}))

const NEON: SavedPeer = {
  id: 'neon-id',
  name: 'neon',
  agent: 'omp',
  model: 'neon-2',
  effort: 'high',
  color: null
}
const FABLE: SavedPeer = {
  id: 'fable-id',
  name: 'fable',
  agent: 'claude',
  model: 'claude-fable-5-2',
  effort: null,
  color: 'peer-3'
}

const lead = { kind: 'agent' as const, sessionId: LEAD }
const owner = { kind: 'owner' as const }
let operation = 0

function envelope() {
  operation += 1
  return {
    sessionId: LEAD,
    clientOperationId: `op-${operation}`,
    expectedRuntimeFence: 1,
    payloadFingerprint: ''
  }
}

function setup(options: Parameters<typeof createConsultRig>[0] = {}): void {
  rig = createConsultRig({ savedPeers: [NEON, FABLE], ...options })
  service = createConsultService(rig.ports)
}

async function consult(
  names: string[],
  brief = 'Is the quarantine flag safe?',
  extra: { fresh?: boolean } = {}
): Promise<string> {
  const started = await service.start(
    {
      envelope: envelope(),
      leadSessionId: LEAD,
      peers: names.map((name) => ({ kind: 'name' as const, name })),
      brief,
      ...extra
    },
    lead
  )
  if (!started.ok) {
    throw new Error(started.reason)
  }
  await flush()
  return started.consultId
}

beforeEach(() => {
  // the lead's pending deliveries outlive a service, as they do across a host's services
  forgetConsultLeadDelivery(LEAD)
  setup()
})

describe('lead-started consults', () => {
  it('starts one consult when the same call is made again while its loop is asked', async () => {
    rig.ports.payer = { startRefusal: () => flush().then(() => null) }
    service = createConsultService(rig.ports)
    const call = {
      envelope: envelope(),
      leadSessionId: LEAD,
      peers: [{ kind: 'name' as const, name: 'neon' }],
      brief: 'Is it safe?'
    }
    const [first, again] = await Promise.all([service.start(call, lead), service.start(call, lead)])
    expect(first).toMatchObject({ ok: true })
    expect(again).toEqual(first)
  })

  it('fans out in parallel, one card per peer, replies in finish order (SC-6)', async () => {
    rig.setRunningLeadTurn('lead-turn-item')
    const consultId = await consult(['neon', 'fable'])
    expect(rig.created).toHaveLength(2)
    expect(rig.cards().map((card) => card.state)).toEqual(['running', 'running'])
    const [neonSession = '', fableSession = ''] = rig.created
    rig.advance(10)
    rig.answer(fableSession, replied('not safe, renewLease releases the lock first'))
    await flush()
    rig.advance(10)
    rig.answer(neonSession, replied('safe if the renew happens first'))
    await flush()
    const waited = await service.wait({ consultId, chunkMs: 10 }, lead)
    expect(waited).toMatchObject({
      ok: true,
      status: 'done',
      replies: [
        { peer: 'fable', state: 'replied', reply: 'not safe, renewLease releases the lock first' },
        { peer: 'neon', state: 'replied', reply: 'safe if the renew happens first' }
      ]
    })
    const cards = rig.cards()
    expect(cards.map((card) => [card.peerKey, card.askedBy, card.state])).toEqual([
      ['saved:neon-id', 'lead', 'replied'],
      ['saved:fable-id', 'lead', 'replied']
    ])
    expect(cards[0]?.peer).toMatchObject({
      name: 'neon',
      agent: 'omp',
      model: 'neon-2',
      effort: 'high'
    })
    expect(cards[0]?.usage).toEqual({ inputTokens: 10, outputTokens: 5, costUsd: null })
    // a lead consult's cards belong to the lead turn that asked
    expect(rig.leadJournal.items()[0]?.turnScope).toEqual({
      kind: 'turn',
      turnItemId: 'lead-turn-item'
    })
  })

  it('returns pending at the chunk and done once every peer settled (SC-9)', async () => {
    const consultId = await consult(['neon'])
    await expect(service.wait({ consultId, chunkMs: 5 }, lead)).resolves.toMatchObject({
      status: 'pending',
      instruction: `quirky consult wait --id ${consultId}`
    })
    const waiting = service.wait({ consultId, chunkMs: 60_000 }, lead)
    rig.answer(rig.created[0] ?? '', replied('done'))
    await expect(waiting).resolves.toMatchObject({ status: 'done' })
  })

  it('reuses the peer session for a follow-up (SC-7) and retires it for --fresh (SC-8)', async () => {
    await consult(['fable'])
    rig.answer('peer-1', replied('first'))
    await flush()
    await consult(['fable'], 'Do restorePane and adoptRemotePty need it too?')
    expect(rig.created).toEqual(['peer-1'])
    rig.answer('peer-1', replied('second'))
    await flush()

    await consult(['fable'], 'Fresh look please', { fresh: true })
    expect(rig.created).toEqual(['peer-1', 'peer-2'])
    expect(rig.closed).toEqual(['peer-1'])
    expect(rig.records.get('peer-1')?.peerOf?.retiredAt).not.toBeNull()
    expect(rig.records.get('peer-2')?.peerOf).toMatchObject({
      leadSessionId: LEAD,
      retiredAt: null
    })
  })

  it('is idempotent on the envelope operation id', async () => {
    const params = {
      envelope: envelope(),
      leadSessionId: LEAD,
      peers: [{ kind: 'name' as const, name: 'neon' }],
      brief: 'brief'
    }
    const first = await service.start(params, lead)
    const second = await service.start(params, lead)
    await flush()
    expect(second).toEqual(first)
    expect(rig.created).toHaveLength(1)
  })

  it('refuses unknown, ineligible and unavailable peers before starting anything (SC-3)', async () => {
    const start = (name: string) =>
      service.start(
        { envelope: envelope(), leadSessionId: LEAD, peers: [{ kind: 'name', name }], brief: 'b' },
        lead
      )
    await expect(start('nobody')).resolves.toMatchObject({ ok: false, reason: 'peer-unknown' })
    await expect(start('pi/some-model')).resolves.toMatchObject({
      ok: false,
      reason: 'peer-ineligible'
    })
    await expect(start('codex/gpt-6')).resolves.toMatchObject({
      ok: false,
      reason: 'peer-unavailable',
      detail: "codex/gpt-6: Codex isn't installed on this host."
    })
    expect(rig.created).toEqual([])
  })

  it('consults an ad hoc peer without saving it (SC-2)', async () => {
    await consult(['claude/claude-opus-5-5'])
    expect(rig.records.get('peer-1')?.peerOf).toMatchObject({
      peerKey: 'ad-hoc:claude/claude-opus-5-5',
      peer: { name: 'claude/claude-opus-5-5', agent: 'claude', effort: null }
    })
  })

  it('refuses a consult, wait or open point from a peer session (SC-12)', async () => {
    const consultId = await consult(['neon'])
    const peer = { kind: 'agent' as const, sessionId: 'peer-1' }
    await expect(
      service.start(
        {
          envelope: envelope(),
          leadSessionId: 'peer-1',
          peers: [{ kind: 'name', name: 'fable' }],
          brief: 'b'
        },
        peer
      )
    ).resolves.toMatchObject({ ok: false, reason: 'caller-is-peer' })
    await expect(service.wait({ consultId }, peer)).resolves.toMatchObject({
      ok: false,
      reason: 'caller-is-peer'
    })
    await expect(
      service.openPoint(
        { envelope: envelope(), leadSessionId: LEAD, peer: 'fable', text: 't' },
        peer
      )
    ).resolves.toMatchObject({ ok: false, reason: 'caller-is-peer' })
    expect(rig.created).toEqual(['peer-1'])
  })

  it('answers a wait only to the chat that started the consult', async () => {
    const consultId = await consult(['neon'])
    rig.addRecord('other-chat', {})
    const other = { kind: 'agent' as const, sessionId: 'other-chat' }
    await expect(service.wait({ consultId, chunkMs: 5 }, owner)).resolves.toMatchObject({
      ok: false,
      reason: 'conflict'
    })
    await expect(service.wait({ consultId, chunkMs: 5 }, other)).resolves.toMatchObject({
      ok: false,
      reason: 'conflict'
    })
    const sent = await service.ownerSend(
      { envelope: envelope(), leadSessionId: LEAD, text: '@@fable thoughts?' },
      owner
    )
    if (!sent.ok) {
      throw new Error('ownerSend refused')
    }
    await expect(
      service.wait({ consultId: sent.consultId, chunkMs: 5 }, lead)
    ).resolves.toMatchObject({ ok: false, reason: 'conflict' })
    await expect(service.wait({ consultId: 'gone', chunkMs: 5 }, lead)).resolves.toMatchObject({
      ok: false,
      reason: 'not-found',
      detail: expect.stringContaining('restarted')
    })
    await expect(service.wait({ consultId, chunkMs: 5 }, lead)).resolves.toMatchObject({
      ok: true,
      status: 'pending'
    })
  })

  it('runs in a folder workspace exactly as in a worktree (SC-35)', async () => {
    rig.addRecord(LEAD, {
      location: location({ workspaceId: 'folder:notes', workspaceKind: 'folder' })
    })
    await consult(['neon'])
    expect(rig.records.get('peer-1')?.location.workspaceId).toBe('folder:notes')
  })
})

describe('failures, retry and stop', () => {
  it('shows a failure on the card, tells the lead, and refunds the budget (SC-32)', async () => {
    setup({ budget: 1 })
    const consultId = await consult(['neon'])
    rig.answer('peer-1', failed('rate-limited'))
    await flush()
    expect(rig.cards()[0]).toMatchObject({ state: 'failed', failure: { reason: 'rate-limited' } })
    await expect(service.wait({ consultId, chunkMs: 5 }, lead)).resolves.toMatchObject({
      replies: [
        { peer: 'neon', state: 'failed', reply: null, failure: 'neon failed: rate limited' }
      ]
    })
    // refunded: a budget of one still admits the next consult without a question
    await consult(['fable'])
    expect(rig.leadJournal.items().some((item) => item.body.kind === 'question')).toBe(false)
  })

  it('retries only the failed peer, free, revising its card and telling the lead next turn', async () => {
    setup({ budget: 2 })
    const consultId = await consult(['neon', 'fable'])
    rig.answer('peer-1', failed('crashed'))
    rig.answer('peer-2', replied('fable says no'))
    await flush()
    await service.wait({ consultId, chunkMs: 5 }, lead)
    await expect(
      service.retry(
        { envelope: envelope(), leadSessionId: LEAD, consultId, peerKey: 'saved:neon-id' },
        owner
      )
    ).resolves.toEqual({ ok: true })
    await flush()
    expect(rig.pendingTurns.map((turn) => turn.request.sessionId)).toEqual(['peer-1'])
    rig.answer('peer-1', replied('neon says yes'))
    await flush()
    expect(rig.cards().map((card) => [card.peerKey, card.state])).toEqual([
      ['saved:neon-id', 'replied'],
      ['saved:fable-id', 'replied']
    ])
    const attached = attachConsultContext(
      { sessionId: LEAD, journal: rig.leadJournal, fence: 1 },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'carry on' }] },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'carry on' }] },
      { clientMessageId: 'sent-1' }
    )
    expect(attached?.body.blocks[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('neon says yes')
    })
    await attached?.markSent()
  })

  it('keeps the partial reply as incomplete when the owner stops a peer (SC-33)', async () => {
    const consultId = await consult(['fable'])
    await expect(
      service.stopPeer(
        { envelope: envelope(), leadSessionId: LEAD, consultId, peerKey: 'saved:fable-id' },
        owner
      )
    ).resolves.toEqual({ ok: true })
    await flush()
    expect(rig.cards()[0]).toMatchObject({
      state: 'incomplete',
      reply: 'partial',
      failure: { reason: 'stopped' }
    })
    await expect(service.wait({ consultId, chunkMs: 5 }, lead)).resolves.toMatchObject({
      replies: [{ state: 'incomplete', reply: 'partial' }]
    })
  })

  it('lets the lead stop only consults it started, and never a peer', async () => {
    const consultId = await consult(['fable'])
    const peer = { kind: 'agent' as const, sessionId: 'peer-1' }
    await expect(
      service.stopPeer(
        { envelope: envelope(), leadSessionId: LEAD, consultId, peerKey: 'saved:fable-id' },
        peer
      )
    ).resolves.toMatchObject({ ok: false, reason: 'caller-is-peer' })
    await expect(
      service.stopPeer(
        { envelope: envelope(), leadSessionId: LEAD, consultId, peerKey: 'saved:fable-id' },
        lead
      )
    ).resolves.toEqual({ ok: true })
    await flush()
    expect(rig.cards()[0]?.state).toBe('incomplete')

    const sent = await service.ownerSend(
      { envelope: envelope(), leadSessionId: LEAD, text: '@@neon thoughts?' },
      owner
    )
    if (!sent.ok) {
      throw new Error('ownerSend refused')
    }
    await expect(
      service.stopPeer(
        {
          envelope: envelope(),
          leadSessionId: LEAD,
          consultId: sent.consultId,
          peerKey: 'saved:neon-id'
        },
        lead
      )
    ).resolves.toMatchObject({ ok: false, reason: 'conflict' })
  })

  it('keeps a consult the lead was handed for a late wait or Retry, then forgets it', async () => {
    const consultId = await consult(['neon'])
    rig.answer('peer-1', failed('crashed'))
    await flush()
    await service.wait({ consultId, chunkMs: 5 }, lead)
    rig.advance(CONSULT_SETTLED_GRACE_MS - 1)
    await expect(
      service.retry(
        { envelope: envelope(), leadSessionId: LEAD, consultId, peerKey: 'saved:neon-id' },
        owner
      )
    ).resolves.toEqual({ ok: true })
    await flush()
    rig.answer('peer-1', replied('second try'))
    await flush()
    // the Retry starts the grace again; a stop of a settled peer only looks the consult up
    const lookUp = () =>
      service.stopPeer(
        { envelope: envelope(), leadSessionId: LEAD, consultId, peerKey: 'saved:neon-id' },
        owner
      )
    rig.advance(CONSULT_SETTLED_GRACE_MS - 1)
    await expect(lookUp()).resolves.toEqual({ ok: true })
    rig.advance(1)
    await expect(lookUp()).resolves.toMatchObject({ ok: false, reason: 'not-found' })
  })

  it('starts the grace when the lead is handed the replies, however late it waits', async () => {
    const consultId = await consult(['neon'])
    rig.answer('peer-1', failed('crashed'))
    await flush()
    rig.advance(CONSULT_SETTLED_GRACE_MS * 2)
    await expect(service.wait({ consultId, chunkMs: 5 }, lead)).resolves.toMatchObject({
      status: 'done'
    })
    rig.advance(CONSULT_SETTLED_GRACE_MS - 1)
    await expect(
      service.retry(
        { envelope: envelope(), leadSessionId: LEAD, consultId, peerKey: 'saved:neon-id' },
        owner
      )
    ).resolves.toEqual({ ok: true })
  })

  it('keeps an @@ consult whose replies could not reach the lead', async () => {
    rig.ports.turns.sendTurn = async () => ({
      kind: 'refused',
      refusal: refuseUnclassified('agent_session_conflict', 'The chat is closed.')
    })
    const sent = await service.ownerSend(
      { envelope: envelope(), leadSessionId: LEAD, text: '@@neon thoughts?' },
      owner
    )
    await vi.waitFor(() => expect(rig.pendingTurns).toHaveLength(1))
    rig.answer('peer-1', replied('neon thinks so'))
    await flush()
    rig.advance(CONSULT_SETTLED_GRACE_MS * 4)
    if (!sent.ok) {
      throw new Error('ownerSend refused')
    }
    await expect(
      service.continueToLead(
        { envelope: envelope(), leadSessionId: LEAD, consultId: sent.consultId },
        owner
      )
    ).resolves.toEqual({ ok: true })
  })

  it('never forgets an @@ consult still waiting on Retry or Continue to lead', async () => {
    const sent = await service.ownerSend(
      { envelope: envelope(), leadSessionId: LEAD, text: '@@neon thoughts?' },
      owner
    )
    await vi.waitFor(() => expect(rig.pendingTurns).toHaveLength(1))
    rig.answer('peer-1', failed('crashed'))
    await flush()
    rig.advance(CONSULT_SETTLED_GRACE_MS * 4)
    if (!sent.ok) {
      throw new Error('ownerSend refused')
    }
    await expect(
      service.continueToLead(
        { envelope: envelope(), leadSessionId: LEAD, consultId: sent.consultId },
        owner
      )
    ).resolves.toEqual({ ok: true })
  })
})

describe('owner-started consults', () => {
  it('queues behind a busy lead, then sends the chat and delivers replies ahead of the owner words (SC-13)', async () => {
    await rig.ownerMessage('Fix the reattach quarantine.')
    rig.setWorking(true)
    const sent = await service.ownerSend(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        text: '@@fable is moving the flag inside the lock enough?'
      },
      owner
    )
    expect(sent).toMatchObject({ ok: true })
    await flush()
    expect(rig.created).toEqual([])
    rig.setWorking(false)
    rig.completeLeadTurn('success')
    await vi.waitFor(() => expect(rig.pendingTurns).toHaveLength(1))
    const brief = rig.pendingTurns[0]?.request.body.blocks[0]
    expect(brief).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Fix the reattach quarantine.')
    })
    expect(brief).toMatchObject({
      text: expect.stringContaining('is moving the flag inside the lock enough?')
    })
    expect(rig.cards()[0]?.askedBy).toBe('owner')
    rig.answer('peer-1', replied('moving it is enough'))
    await vi.waitFor(() => expect(rig.leadSends).toHaveLength(1))
    // the journal keeps the owner's words; the replies ride ahead of them for the lead only
    expect(rig.leadSends[0]).toBe('@@fable is moving the flag inside the lock enough?')
    const attached = attachConsultContext(
      { sessionId: LEAD, journal: rig.leadJournal, fence: 1 },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: rig.leadSends[0] ?? '' }] },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: rig.leadSends[0] ?? '' }] },
      { clientMessageId: 'sent-1' }
    )
    const delivered = attached?.body.blocks[0]
    expect(delivered).toMatchObject({ type: 'text' })
    const text = delivered?.type === 'text' ? delivered.text : ''
    expect(text.indexOf('moving it is enough')).toBeLessThan(text.indexOf('@@fable is moving'))
  })

  it('sends only the catch-up to a peer whose session is already open', async () => {
    await rig.ownerMessage('first owner message')
    await service.ownerSend(
      { envelope: envelope(), leadSessionId: LEAD, text: '@@fable first ask' },
      owner
    )
    await vi.waitFor(() => expect(rig.pendingTurns).toHaveLength(1))
    rig.answer('peer-1', replied('one'))
    await vi.waitFor(() => expect(rig.leadSends).toHaveLength(1))
    await rig.ownerMessage('second owner message')
    await service.ownerSend(
      { envelope: envelope(), leadSessionId: LEAD, text: '@@fable second ask' },
      owner
    )
    await vi.waitFor(() => expect(rig.pendingTurns).toHaveLength(1))
    const brief = rig.pendingTurns[0]?.request.body.blocks[0]
    const text = brief?.type === 'text' ? brief.text : ''
    expect(text).toContain('second owner message')
    expect(text).not.toContain('first owner message')
  })

  it('pauses the lead turn when a peer fails until Continue to lead', async () => {
    const sent = await service.ownerSend(
      { envelope: envelope(), leadSessionId: LEAD, text: '@@neon @@fable thoughts?' },
      owner
    )
    await vi.waitFor(() => expect(rig.pendingTurns).toHaveLength(2))
    rig.answer('peer-1', failed('crashed'))
    rig.answer('peer-2', replied('fable thinks yes'))
    await flush()
    expect(rig.leadSends).toEqual([])
    if (!sent.ok) {
      throw new Error('ownerSend refused')
    }
    await expect(
      service.continueToLead(
        { envelope: envelope(), leadSessionId: LEAD, consultId: sent.consultId },
        owner
      )
    ).resolves.toEqual({ ok: true })
    expect(rig.leadSends).toEqual(['@@neon @@fable thoughts?'])
  })

  it('returns at once behind a busy lead, and a peer stopped before it starts never runs', async () => {
    rig.setWorking(true)
    const sent = await service.ownerSend(
      { envelope: envelope(), leadSessionId: LEAD, text: '@@fable is it safe?' },
      owner
    )
    if (!sent.ok) {
      throw new Error('ownerSend refused')
    }
    await expect(
      service.stopPeer(
        {
          envelope: envelope(),
          leadSessionId: LEAD,
          consultId: sent.consultId,
          peerKey: 'saved:fable-id'
        },
        owner
      )
    ).resolves.toEqual({ ok: true })
    rig.setWorking(false)
    rig.completeLeadTurn('success')
    await vi.waitFor(() =>
      expect(rig.cards()[0]).toMatchObject({ state: 'failed', failure: { reason: 'stopped' } })
    )
    expect(rig.created).toEqual([])
    expect(rig.pendingTurns).toEqual([])
  })

  it('refuses an @@ message that names no saved or ad hoc peer', async () => {
    await expect(
      service.ownerSend(
        { envelope: envelope(), leadSessionId: LEAD, text: 'no mention here' },
        owner
      )
    ).resolves.toMatchObject({ ok: false, reason: 'peer-unknown' })
  })
})

describe('peer cards', () => {
  it('carries the peer, who asked, the model and the usage, kept after the preset is gone (SC-15, SC-18)', async () => {
    const savedPeers = [NEON, FABLE]
    rig = createConsultRig({ savedPeers })
    rig.addRecord(LEAD, { options: { model: 'claude-opus-5-5' } })
    service = createConsultService(rig.ports)
    await consult(['fable'])
    rig.answer('peer-1', replied('the lock is released early'))
    await flush()
    savedPeers.splice(1, 1)
    expect(rig.cards()[0]).toMatchObject({
      kind: 'peer-card',
      peerKey: 'saved:fable-id',
      peerSessionId: 'peer-1',
      askedBy: 'lead',
      askedByLabel: 'Opus',
      peer: {
        name: 'fable',
        agent: 'claude',
        model: 'claude-fable-5-2',
        color: 'peer-3',
        harnessVersion: null
      },
      state: 'replied',
      reply: 'the lock is released early',
      usage: { inputTokens: 10, outputTokens: 5, costUsd: null },
      startedAt: expect.any(Number),
      finishedAt: expect.any(Number)
    })
  })

  it('records the effort a peer with none ran at, as its harness resolved it (SC-15)', async () => {
    rig = createConsultRig({ savedPeers: [NEON, FABLE] })
    service = createConsultService(rig.ports)
    await consult(['fable'])
    const peer = rig.records.get('peer-1')
    if (!peer) {
      throw new Error('peer-1 was never created')
    }
    rig.records.set('peer-1', { ...peer, options: { model: 'claude-fable-5-2', effort: 'medium' } })
    rig.answer('peer-1', replied('ok'))
    await flush()
    expect(rig.cards()[0]?.peer.effort).toBe('medium')
    expect(rig.records.get('peer-1')?.peerOf?.peer.effort).toBeNull()
  })

  it('names the harness version a launch probed, even after the session was founded (SC-15)', async () => {
    rig = createConsultRig({ savedPeers: [NEON, FABLE] })
    let probed: string | null = null
    rig.ports.harnessVersion = (agent) => (agent === 'claude' ? probed : null)
    service = createConsultService(rig.ports)
    await consult(['fable'])
    expect(rig.records.get('peer-1')?.peerOf?.peer.harnessVersion).toBeNull()
    probed = '2.1.280'
    rig.answer('peer-1', replied('ok'))
    await flush()
    expect(rig.cards()[0]?.peer.harnessVersion).toBe('2.1.280')
  })

  it('shows what a running peer does, and clears it when the peer settles (SC-16)', async () => {
    await consult(['neon'])
    rig.pendingTurns[0]?.request.onActivity?.('reading reattach.ts')
    await flush()
    expect(rig.cards()[0]).toMatchObject({ state: 'running', activity: 'reading reattach.ts' })
    rig.answer('peer-1', replied('safe'))
    await flush()
    expect(rig.cards()[0]).toMatchObject({ state: 'replied', activity: null })
  })
})

describe('peer sessions', () => {
  it('keeps the old model until Start fresh, then names the change (SC-14, SC-18)', async () => {
    const savedPeers = [NEON, FABLE]
    rig = createConsultRig({ savedPeers })
    const retiredWhenClosed: (number | null | undefined)[] = []
    rig.ports.closePeerChild = async (sessionId) => {
      retiredWhenClosed.push(rig.records.get(sessionId)?.peerOf?.retiredAt)
      rig.closed.push(sessionId)
    }
    service = createConsultService(rig.ports)
    await consult(['fable'])
    rig.answer('peer-1', replied('first'))
    await flush()
    savedPeers[1] = { ...FABLE, model: 'claude-fable-6' }
    await consult(['fable'])
    expect(rig.created).toEqual(['peer-1'])
    expect(rig.records.get('peer-1')?.peerOf?.peer.model).toBe('claude-fable-5-2')
    rig.answer('peer-1', replied('second'))
    await flush()

    await service.startFresh(
      { envelope: envelope(), leadSessionId: LEAD, peerKey: 'saved:fable-id' },
      owner
    )
    expect(rig.closed).toEqual(['peer-1'])
    // the child stops while the record is still live, so no retired peer keeps running
    expect(retiredWhenClosed).toEqual([null])
    expect(rig.records.get('peer-1')?.peerOf?.retiredAt).toEqual(expect.any(Number))
    await consult(['fable'])
    expect(rig.created).toEqual(['peer-1', 'peer-2'])
    expect(rig.cards().at(-1)).toMatchObject({
      peer: { model: 'claude-fable-6' },
      modelChangedFrom: 'claude-fable-5-2'
    })
  })
})

describe('closing the lead', () => {
  it('stops its peers, dismisses its budget question, drops a queued @@ and forgets it all', async () => {
    setup({ budget: 1 })
    const running = await consult(['fable'])
    const asking = await consult(['neon'])
    expect(rig.leadJournal.items().some((item) => item.body.kind === 'question')).toBe(true)
    rig.setWorking(true)
    await service.ownerSend(
      { envelope: envelope(), leadSessionId: LEAD, text: '@@neon queued?' },
      owner
    )
    await service.closeLead(LEAD)
    await flush()
    expect(rig.cards()[0]?.state).toBe('incomplete')
    const question = rig.leadJournal.items().find((item) => item.body.kind === 'question')?.body
    expect(question).toMatchObject({ resolution: { state: 'cancelled' } })
    for (const consultId of [running, asking]) {
      await expect(service.wait({ consultId, chunkMs: 5 }, lead)).resolves.toMatchObject({
        ok: false,
        reason: 'not-found'
      })
    }
    rig.setWorking(false)
    rig.completeLeadTurn('success')
    await flush()
    expect(rig.created).toEqual(['peer-1'])
  })
})

describe('open points', () => {
  it('files a lead open point, marks a card open, and resolves them (SC-6, SC-19, SC-20)', async () => {
    const filed = await service.openPoint(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        peer: 'neon',
        text: 'neon says the renew holds the lock'
      },
      lead
    )
    expect(filed).toMatchObject({ ok: true })
    await consult(['fable'])
    rig.answer('peer-1', replied('the lock is released early'))
    await flush()
    const card = rig.leadJournal.items().find((item) => item.body.kind === 'peer-card')
    const marked = await service.markOpen(
      { envelope: envelope(), leadSessionId: LEAD, peerCardItemId: card?.itemId ?? '' },
      owner
    )
    expect(marked).toMatchObject({ ok: true })
    expect(rig.openPoints().map(({ body }) => body)).toMatchObject([
      { source: 'lead', state: 'open', peerName: 'neon' },
      { source: 'owner', state: 'open', peerName: 'fable', text: 'the lock is released early' }
    ])
    if (!filed.ok || !marked.ok) {
      throw new Error('refused')
    }
    await service.resolve(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        openPointId: filed.openPointId,
        resolution: 'sided-peer'
      },
      owner
    )
    await service.resolve(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        openPointId: marked.openPointId,
        resolution: 'dismissed'
      },
      owner
    )
    const send = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'next' }]
    }
    const attached = attachConsultContext(
      { sessionId: LEAD, journal: rig.leadJournal, fence: 1 },
      send,
      send,
      { clientMessageId: 'sent-1' }
    )
    const text = attached?.body.blocks[0]?.type === 'text' ? attached.body.blocks[0].text : ''
    expect(text).toContain('The owner sided with neon on: neon says the renew holds the lock')
    expect(text).not.toContain('the lock is released early')
    const oweAgain = await attached?.markSent()
    expect(rig.openPoints().map(({ body }) => body.deliveredToLead)).toEqual([true, false])
    // told once: the next send carries nothing
    expect(
      attachConsultContext({ sessionId: LEAD, journal: rig.leadJournal, fence: 1 }, send, send, {
        clientMessageId: 'sent-1'
      })
    ).toBeNull()
    // the lead refused that send after all
    await oweAgain?.(1)
    expect(rig.openPoints().map(({ body }) => body.deliveredToLead)).toEqual([false, false])
  })
})

describe('roster', () => {
  it('answers the lead itself, and refuses a peer or another chat', async () => {
    await consult(['neon'])
    rig.addRecord('other-chat', {})
    await expect(service.roster({ leadSessionId: LEAD }, lead)).resolves.toMatchObject({
      ok: true
    })
    await expect(
      service.roster({ leadSessionId: LEAD }, { kind: 'agent', sessionId: 'peer-1' })
    ).resolves.toMatchObject({ ok: false, reason: 'caller-is-peer' })
    await expect(
      service.roster({ leadSessionId: LEAD }, { kind: 'agent', sessionId: 'other-chat' })
    ).resolves.toMatchObject({ ok: false, reason: 'conflict' })
  })

  it('lists saved peers then one ad hoc row per eligible harness, with why one is unavailable', async () => {
    const roster = await service.roster({ leadSessionId: LEAD }, owner)
    expect(roster).toMatchObject({ ok: true })
    const peers = roster.ok ? roster.peers : []
    expect(
      peers.map((peer) => [peer.name, peer.model, peer.saved, peer.unavailableReason])
    ).toEqual([
      ['neon', 'neon-2', true, null],
      ['fable', 'claude-fable-5-2', true, null],
      ['claude/', '', false, null],
      ['codex/', '', false, "Codex isn't installed on this host"],
      ['omp/', '', false, null],
      ['antigravity/', '', false, null]
    ])
  })
})
