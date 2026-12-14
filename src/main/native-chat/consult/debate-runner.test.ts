import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import type { SavedPeer } from '../../../shared/consult/consult-saved-peer'
import { peerToolDecision } from '../../../shared/plugins/workflow-read-only-policy'
import { createStructuredAgentSessionId } from '../../../shared/structured-agent-session-create'
import { installConsultPeerSource, isConsultPeerSession } from '../consult-peer-session-gate'
import { newestOwnerMessageId } from './consult-budget'
import { leadMessageSource } from './consult-context-builder'
import { attachConsultContext, forgetConsultLeadDelivery } from './consult-lead-delivery'
import { createConsultService, type HostConsultService } from './consult-service'
import {
  createConsultRig,
  failed,
  flush,
  LEAD,
  parkPeerTurn,
  replied,
  type ConsultRig
} from './consult-service.test-support'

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
  effort: null,
  color: null
}
const FABLE: SavedPeer = {
  id: 'fable-id',
  name: 'fable',
  agent: 'claude',
  model: 'claude-fable-5-2',
  effort: null,
  color: null
}

const owner = { kind: 'owner' as const }
const lead = { kind: 'agent' as const, sessionId: LEAD }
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

beforeEach(() => {
  forgetConsultLeadDelivery(LEAD)
  setup()
})

async function startDebate(rounds?: number): Promise<string> {
  const started = await service.debateStart(
    {
      envelope: envelope(),
      leadSessionId: LEAD,
      peer: { kind: 'name', name: 'neon' },
      topic: 'is a per-worktree cache right for git status?',
      ...(rounds === undefined ? {} : { rounds })
    },
    owner
  )
  if (!started.ok) {
    throw new Error(started.detail)
  }
  await flush()
  return started.debateId
}

function waiting(sessionId: string) {
  return rig.pendingTurns.find((turn) => turn.request.sessionId === sessionId)?.request
}

function words(body: AgentJournalMessageItem): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/** What the lead's adapter receives for the waiting lead turn: the instruction ahead of the words. */
async function deliveredToLead(): Promise<string> {
  await vi.waitFor(() => expect(waiting(LEAD)).toBeDefined())
  const body = waiting(LEAD)?.body
  if (!body) {
    throw new Error('no lead turn waits')
  }
  const attached = attachConsultContext(
    { sessionId: LEAD, journal: rig.leadJournal, fence: 1 },
    body,
    body
  )
  return attached ? words(attached.body) : words(body)
}

async function answer(sessionId: string, reply: string): Promise<void> {
  await vi.waitFor(() => expect(waiting(sessionId)).toBeDefined())
  rig.answer(sessionId, replied(reply))
  await flush()
}

async function control(debateId: string, action: 'wrap-up' | 'stop' | 'add-round') {
  return service.debateControl(
    { envelope: envelope(), leadSessionId: LEAD, debateId, action },
    owner
  )
}

/** Runs a debate of `rounds` rounds through its summary, answering the check with `check`. */
async function runToCheck(rounds: number): Promise<void> {
  for (let round = 1; round <= rounds; round += 1) {
    await answer(LEAD, `lead says ${round}`)
    await answer('peer-1', `neon says ${round}`)
  }
  await answer(LEAD, 'Agreed: per-worktree caches. Open: a shared watcher.')
}

describe('DebateRunner', () => {
  it("names a sender on the lead's debate sends, so they never count as owner messages", async () => {
    await startDebate(2)
    await vi.waitFor(() => expect(waiting(LEAD)).toBeDefined())
    const body = waiting(LEAD)?.body
    if (!body) {
      throw new Error('no lead turn waits')
    }
    expect(body.from).toMatchObject({ kind: 'agent' })
    expect(
      newestOwnerMessageId([{ itemId: 'x', revision: 1, sequence: 1, observedAt: 1, body }])
    ).toBeNull()
    // peers are created with a bare UUID, leads with an agent-prefixed id; both must name a sender
    const uuid = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0'
    for (const id of [createStructuredAgentSessionId('claude', () => uuid), uuid]) {
      expect(leadMessageSource(id, 'neon (debate)')).not.toBeNull()
    }
  })

  it('starts at once with a round marker and queues the lead turn with the instruction (SC-21)', async () => {
    rig.setWorking(true)
    const debateId = await startDebate(3)

    expect(rig.records.get(LEAD)?.debate).toMatchObject({
      debateId,
      round: 1,
      rounds: 3,
      phase: 'lead-turn'
    })
    expect(rig.debateRounds()).toEqual([
      expect.objectContaining({ round: 1, rounds: 3, state: 'running', peerName: 'neon' })
    ])
    expect(waiting(LEAD)).toMatchObject({ delivery: 'queue' })
    const delivered = await deliveredToLead()
    expect(delivered).toContain('round 1 of 3')
    expect(delivered).toContain('is a per-worktree cache right for git status?')
    expect(delivered).toContain('no file edits')
  })

  it('uses the default round count from settings when none is given (SC-21)', async () => {
    setup({ debateDefaultRounds: 2 })
    await startDebate()

    expect(rig.records.get(LEAD)?.debate?.rounds).toBe(2)
  })

  it('alternates turns verbatim with one peer session, then summarizes and checks (SC-22, SC-26)', async () => {
    await startDebate(2)
    await answer(LEAD, 'lead opening')
    expect(
      words(waiting('peer-1')?.body ?? { kind: 'message', role: 'user', blocks: [] })
    ).toContain('lead opening')
    await answer('peer-1', 'neon rebuttal')
    expect(await deliveredToLead()).toContain('neon rebuttal')
    expect(await deliveredToLead()).toContain('round 2 of 2')
    await answer(LEAD, 'lead round two')
    await answer('peer-1', 'neon round two')
    expect(await deliveredToLead()).toContain('quirky consult open-point neon')
    await answer(LEAD, 'Agreed: caches. Open: a watcher.')
    const checkBrief = words(
      waiting('peer-1')?.body ?? { kind: 'message', role: 'user', blocks: [] }
    )
    expect(checkBrief).toContain('Agreed: caches. Open: a watcher.')
    expect(checkBrief).toContain('DISPUTE:')
    await answer('peer-1', 'CONFIRM')

    await vi.waitFor(() => expect(rig.records.get(LEAD)?.debate).toBeUndefined())
    expect(rig.created).toEqual(['peer-1'])
    expect(rig.cards().map((card) => card.debate)).toEqual([
      expect.objectContaining({ round: 1, check: false }),
      expect.objectContaining({ round: 2, check: false }),
      expect.objectContaining({ round: 2, check: true })
    ])
    expect(rig.debateRounds().map((round) => [round.round, round.state])).toEqual([
      [1, 'finished'],
      [2, 'finished']
    ])
    expect(rig.openPoints()).toEqual([])
  })

  it('turns each dispute line of the check into an Open marker on the check card (SC-26)', async () => {
    await startDebate(1)
    await runToCheck(1)
    await answer(
      'peer-1',
      "DISPUTE: I didn't agree to skip invalidation on fetch\nDISPUTE: the watcher is per repo"
    )

    expect(rig.openPoints().map(({ body }) => [body.text, body.source, body.peerName])).toEqual([
      ["I didn't agree to skip invalidation on fetch", 'debate-check', 'neon'],
      ['the watcher is per repo', 'debate-check', 'neon']
    ])
    expect(rig.openPoints()[0]?.body.sourceItemId).toBe(
      rig.leadJournal.items().findLast((item) => item.body.kind === 'peer-card')?.itemId
    )
  })

  it('creates no Open marker for a check reply in neither form (SC-26)', async () => {
    await startDebate(1)
    await runToCheck(1)
    await answer('peer-1', 'Mostly fair, though I would phrase the watcher differently.')

    expect(rig.openPoints()).toEqual([])
    expect(rig.cards().at(-1)).toMatchObject({ state: 'replied', debate: { check: true } })
  })

  it('keeps the peer from consulting on its check turn, and records disputes without it (SC-12)', async () => {
    await startDebate(1)
    await runToCheck(1)
    await vi.waitFor(() => expect(waiting('peer-1')).toBeDefined())
    expect(rig.records.get(LEAD)?.debate?.phase).toBe('check')
    const checkBrief = words(
      waiting('peer-1')?.body ?? { kind: 'message', role: 'user', blocks: [] }
    )
    expect(checkBrief).toContain('DISPUTE:')
    expect(checkBrief).not.toContain('quirky consult')

    installConsultPeerSource((sessionId) => rig.records.get(sessionId)?.peerOf)
    try {
      expect(isConsultPeerSession('peer-1')).toBe(true)
      for (const command of [
        'quirky consult fable "is the summary fair?"',
        'quirky consult open-point neon "the watcher is per repo"'
      ]) {
        expect(peerToolDecision({ tool: 'bash', command })).toBe('deny')
      }
    } finally {
      installConsultPeerSource(null)
    }

    const peer = { kind: 'agent' as const, sessionId: 'peer-1' }
    await expect(
      service.start(
        {
          envelope: envelope(),
          leadSessionId: LEAD,
          peers: [{ kind: 'name', name: 'fable' }],
          brief: 'is the summary fair?'
        },
        peer
      )
    ).resolves.toMatchObject({ ok: false, reason: 'caller-is-peer' })
    await expect(
      service.openPoint(
        {
          envelope: envelope(),
          leadSessionId: LEAD,
          peer: 'neon',
          text: 'the watcher is per repo'
        },
        peer
      )
    ).resolves.toMatchObject({ ok: false, reason: 'caller-is-peer' })
    expect(rig.created).toEqual(['peer-1'])
    expect(rig.openPoints()).toEqual([])

    await answer('peer-1', 'DISPUTE: the watcher is per repo')
    expect(rig.openPoints().map(({ body }) => [body.text, body.source])).toEqual([
      ['the watcher is per repo', 'debate-check']
    ])
    expect(rig.created).toEqual(['peer-1'])
  })

  it('shows an owner interjection to both sides without changing the round count, and resets the budget (SC-23)', async () => {
    setup({ budget: 1 })
    await startDebate(2)
    await service.start(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        peers: [{ kind: 'name', name: 'fable' }],
        brief: 'first'
      },
      lead
    )
    await answer('peer-1', 'fable first')
    await rig.ownerMessage('Assume up to 40 worktrees per repo')
    // a new owner message starts a new count, so this consult is charged, not asked about
    await service.start(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        peers: [{ kind: 'name', name: 'fable' }],
        brief: 'second'
      },
      lead
    )
    await answer('peer-1', 'fable second')
    await answer(LEAD, 'lead opening')

    const brief = words(waiting('peer-2')?.body ?? { kind: 'message', role: 'user', blocks: [] })
    expect(brief).toContain('Assume up to 40 worktrees per repo')
    expect(rig.records.get(LEAD)?.debate).toMatchObject({ round: 1, rounds: 2 })
    expect(rig.leadJournal.items().some((item) => item.body.kind === 'question')).toBe(false)
    await answer('peer-2', 'neon rebuttal')
    // the interjection never ran a lead turn of its own, so the lead's next turn carries it
    const toLead = await deliveredToLead()
    expect(toLead).toContain('Assume up to 40 worktrees per repo')
    expect(toLead).toContain('round 2 of 2')
  })

  it("hands an interjection the lead's turns no longer carried to its next send (SC-23)", async () => {
    const nextSend = (): string => {
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'what now?' }]
      }
      const attached = attachConsultContext(
        { sessionId: LEAD, journal: rig.leadJournal, fence: 1 },
        body,
        body
      )
      return attached ? words(attached.body) : ''
    }
    await startDebate(1)
    await runToCheck(1)
    await rig.ownerMessage('Also weigh the memory cost')
    await answer('peer-1', 'CONFIRM')
    await vi.waitFor(() => expect(rig.records.get(LEAD)?.debate).toBeUndefined())
    expect(nextSend()).toContain('Also weigh the memory cost')

    forgetConsultLeadDelivery(LEAD)
    const debateId = await startDebate(2)
    await answer(LEAD, 'lead opening')
    await rig.ownerMessage('Stop after this')
    await control(debateId, 'stop')
    expect(nextSend()).toContain('Stop after this')
  })

  it("carries a third peer's reply into the debate peer's next brief (SC-25)", async () => {
    await startDebate(2)
    await answer(LEAD, 'lead opening')
    await answer('peer-1', 'neon rebuttal')
    await service.start(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        peers: [{ kind: 'name', name: 'fable' }],
        brief: 'is neon right?'
      },
      lead
    )
    await answer('peer-2', 'fable thinks the watcher leaks')
    await answer(LEAD, 'lead round two')

    const brief = words(waiting('peer-1')?.body ?? { kind: 'message', role: 'user', blocks: [] })
    expect(brief).toContain('fable replied: fable thinks the watcher leaks')
    expect(brief).toContain('lead round two')
    expect(brief).not.toContain('neon rebuttal')
  })

  it('wraps up after the current turn, straight to the summary and check (SC-24a)', async () => {
    const debateId = await startDebate(3)
    await answer(LEAD, 'lead opening')
    await vi.waitFor(() => expect(waiting('peer-1')).toBeDefined())
    expect(await control(debateId, 'wrap-up')).toEqual({ ok: true })
    expect(rig.debateRounds()[0]?.state).toBe('wrapping-up')
    await answer('peer-1', 'neon rebuttal')

    expect(await deliveredToLead()).toContain('closing summary')
    await answer(LEAD, 'summary')
    await answer('peer-1', 'CONFIRM')
    expect(rig.debateRounds().map((round) => [round.round, round.state])).toEqual([[1, 'finished']])
  })

  it('stops the active turn at once and ends with no summary (SC-24b)', async () => {
    const debateId = await startDebate(3)
    await answer(LEAD, 'lead opening')
    await vi.waitFor(() => expect(waiting('peer-1')).toBeDefined())

    expect(await control(debateId, 'stop')).toEqual({ ok: true })

    expect(waiting('peer-1')).toBeUndefined()
    expect(rig.debateRounds().map((round) => round.state)).toEqual(['stopped'])
    expect(rig.records.get(LEAD)?.debate).toBeUndefined()
    await flush()
    expect(waiting(LEAD)).toBeUndefined()
    expect(await control(debateId, 'stop')).toMatchObject({ ok: false, reason: 'not-found' })
  })

  it('adds a round with +1 round (SC-24c)', async () => {
    const debateId = await startDebate(3)
    await control(debateId, 'add-round')

    expect(rig.records.get(LEAD)?.debate?.rounds).toBe(4)
    expect(rig.debateRounds()[0]).toMatchObject({ round: 1, rounds: 4 })
  })

  it('pauses on a failed peer turn until Retry, then carries on (SC-28)', async () => {
    await startDebate(1)
    await answer(LEAD, 'lead opening')
    await vi.waitFor(() => expect(waiting('peer-1')).toBeDefined())
    rig.answer('peer-1', failed('crashed'))
    await flush()
    expect(rig.records.get(LEAD)?.debate?.phase).toBe('paused')
    expect(rig.debateRounds()[0]?.state).toBe('paused')

    const card = rig.cards()[0]
    await service.retry(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        consultId: card?.consultId ?? '',
        peerKey: 'saved:neon-id'
      },
      owner
    )
    await answer('peer-1', 'neon rebuttal')

    expect(await deliveredToLead()).toContain('closing summary')
    expect(rig.debateRounds()[0]?.state).toBe('running')
    expect(rig.records.get(LEAD)?.debate?.phase).toBe('summary')
  })

  it('ends a debate as stopped when a lead turn fails, as a lead turn has no Retry (SC-28)', async () => {
    await startDebate(2)
    await vi.waitFor(() => expect(waiting(LEAD)).toBeDefined())
    rig.answer(LEAD, failed('crashed'))
    await flush()

    await vi.waitFor(() => expect(rig.records.get(LEAD)?.debate).toBeUndefined())
    expect(rig.debateRounds()[0]?.state).toBe('stopped')
    expect(service.debates.running(LEAD)).toBeNull()
    expect(waiting('peer-1')).toBeUndefined()
  })

  it('refuses a second debate in the same chat and a debate started by the agent (SC-21)', async () => {
    await startDebate(3)
    const again = await service.debateStart(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        peer: { kind: 'name', name: 'neon' },
        topic: 'again'
      },
      owner
    )
    const byAgent = await service.debateStart(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        peer: { kind: 'name', name: 'neon' },
        topic: 'x'
      },
      lead
    )

    expect(again).toMatchObject({ ok: false, reason: 'conflict' })
    expect(byAgent).toMatchObject({ ok: false, reason: 'conflict' })
  })
})

describe('Save as decision', () => {
  async function finishedDebate(): Promise<string> {
    const debateId = await startDebate(1)
    await runToCheck(1)
    await answer('peer-1', 'CONFIRM')
    await vi.waitFor(() => expect(rig.records.get(LEAD)?.debate).toBeUndefined())
    return debateId
  }

  function save(debateId: string) {
    return service.debateSaveDecision(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        debateId,
        title: 'Per-worktree status caches',
        context: 'git status is slow',
        decision: 'cache per worktree',
        consequences: 'a watcher per repo'
      },
      owner
    )
  }

  it('rechecks the owner at dispatch, discloses only reviewed fields and journals a single receipt', async () => {
    const phone = {
      kind: 'owner' as const,
      transport: { kind: 'paired-device' as const, subject: 'phone-1' }
    }
    const debateId = await finishedDebate()
    const read = { envelope: envelope(), leadSessionId: LEAD }
    const destination = { pluginKey: 'lab.notebook', projectKey: 'project:a', generation: 'v1' }
    const fields = {
      title: 'Cache policy',
      context: 'Reviewed',
      summary: 'Use TTL',
      openPoints: 'Duration'
    }
    const request = { ...read, debateId, destination, ...fields }
    expect(await service.debateDestinations(read, phone)).toEqual({ ok: true, destinations: [] })
    expect(await service.debateExport(request, phone)).toMatchObject({
      ok: false,
      reason: 'unavailable'
    })
    expect(rig.savedDecisions).toEqual([])
    const write = vi.fn()
    const target = { ...destination, title: 'Save note', translations: undefined }
    const list = vi.fn(async () => [target])
    const registry: NonNullable<ReturnType<typeof rig.ports.consultExports>> = {
      list,
      save: async (caller, workspace, selected, lead, id, reviewed, check) => {
        check?.()
        write(caller, workspace, selected, lead, id, reviewed)
        return { reference: 'N-7' }
      }
    }
    rig.ports.consultExports = () => registry
    expect(await service.debateDestinations(read, phone)).toEqual({
      ok: true,
      destinations: [target]
    })
    expect(list).toHaveBeenCalledWith(phone.transport, 'workspace-1')
    expect(await service.debateExport(request, { kind: 'agent', sessionId: LEAD })).toMatchObject({
      ok: false
    })
    rig.ports.turns.fence = () => 2
    expect(await service.debateExport(request, phone)).toMatchObject({
      ok: false,
      reason: 'unavailable'
    })
    expect(write).not.toHaveBeenCalled()
    rig.ports.turns.fence = () => 1
    const [first, second] = await Promise.all([
      service.debateExport(request, phone),
      service.debateExport(request, phone)
    ])
    expect(first).toEqual({ ok: true, reference: 'N-7' })
    expect(second).toMatchObject({ ok: false, reason: 'conflict' })
    expect(write).toHaveBeenCalledWith(
      phone.transport,
      'workspace-1',
      destination,
      LEAD,
      debateId,
      fields
    )
    expect(rig.debateRounds().at(-1)?.decision).toMatchObject({ state: 'saved', decisionId: 'N-7' })
    expect(await save(debateId)).toMatchObject({ ok: false, reason: 'conflict' })
    expect(rig.savedDecisions).toEqual([])
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('files the decision once and records its id on the closing round (SC-27)', async () => {
    const debateId = await finishedDebate()
    expect(rig.debateRounds().at(-1)?.decision).toEqual({
      state: 'available',
      decisionId: null,
      reason: null
    })

    expect(await save(debateId)).toEqual({ ok: true, decisionId: 'D-1' })
    expect(rig.savedDecisions).toEqual([
      { workspaceId: 'workspace-1', title: 'Per-worktree status caches' }
    ])
    expect(rig.debateRounds().at(-1)?.decision).toEqual({
      state: 'saved',
      decisionId: 'D-1',
      reason: null
    })
    expect(await save(debateId)).toMatchObject({ ok: false, reason: 'conflict' })
    expect(rig.savedDecisions).toHaveLength(1)
  })

  it('is unavailable, with the reason, in a workspace the issue store cannot resolve (SC-27)', async () => {
    rig.setDecisionUnavailable('Workspace project is missing or ambiguous')
    const debateId = await finishedDebate()

    expect(rig.debateRounds().at(-1)?.decision).toEqual({
      state: 'unavailable',
      decisionId: null,
      reason: 'Workspace project is missing or ambiguous'
    })
    expect(await save(debateId)).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(rig.savedDecisions).toEqual([])
  })

  it('refuses to save a debate that was stopped after an earlier round finished (SC-27)', async () => {
    const debateId = await startDebate(3)
    await answer(LEAD, 'lead opening')
    await answer('peer-1', 'neon rebuttal')
    await vi.waitFor(() => expect(rig.debateRounds()).toHaveLength(2))
    await control(debateId, 'stop')

    expect(rig.debateRounds().map((round) => round.state)).toEqual(['finished', 'stopped'])
    expect(await save(debateId)).toMatchObject({ ok: false, reason: 'not-found' })
    expect(rig.savedDecisions).toEqual([])
  })

  it('refuses to save a debate that has not finished (SC-27)', async () => {
    const debateId = await startDebate(1)

    expect(await save(debateId)).toMatchObject({ ok: false, reason: 'conflict' })
  })
})
