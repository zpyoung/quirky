import { beforeEach, describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '../../../shared/agent-session-record'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../shared/agent-session-wire'
import type { AgentStatusStructuredSessionSubject } from '../../../shared/agent-status-subject'
import { openPointIdentity } from '../../../shared/consult/consult-journal-items'
import type { AgentSessionPeerOf } from '../../../shared/consult/consult-peer-record'
import type { SavedPeer } from '../../../shared/consult/consult-saved-peer'
import { collectAgentSessionRestartProbes } from '../../runtime/agent-session-restart-reconciliation'
import type { StructuredAgentSessionForkCreateInput } from '../../runtime/rpc/methods/structured-agent-session-fork-create'
import { forkStructuredAgentSession } from '../../runtime/rpc/methods/structured-agent-session-fork'
import { createStructuredAgentSessionTabSurface } from '../agent-session-wire/structured-agent-session-host-tabs'
import { createStructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import {
  attachConsultContext,
  forgetConsultLeadDelivery,
  queueLeadNote
} from './consult-lead-delivery'
import { createConsultService, type HostConsultService } from './consult-service'
import {
  createConsultRig,
  flush,
  LEAD,
  parkPeerTurn,
  replied,
  type ConsultRig
} from './consult-service.test-support'
import {
  createConsultSessionLifecycle,
  endClosedChatTabSession,
  forkedConsultItems,
  withoutPeerRows,
  withoutPeerStatus,
  type ChatTabCloseHost,
  type ConsultSessionLifecycle
} from './consult-session-lifecycle-hooks'
import { NOTHING_WORKS } from './lead-replacement.test-support'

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

const PEER_OF: AgentSessionPeerOf = {
  leadSessionId: LEAD,
  peerKey: 'saved:neon-id',
  peer: {
    name: 'neon',
    agent: 'omp',
    model: 'neon-2',
    effort: null,
    color: 'peer-1',
    harnessVersion: null
  },
  lastContextItemId: null,
  retiredAt: null
}

function record(sessionId: string, fields: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  return {
    schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'folder'
    },
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/.claude' },
    lease: {
      sessionId,
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'key-1',
      claimStatus: 'live',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1,
    updatedAt: 1,
    ...fields
  }
}

async function consult(peer: string, brief: string): Promise<void> {
  const started = await service.start(
    { envelope: envelope(), leadSessionId: LEAD, peers: [{ kind: 'name', name: peer }], brief },
    lead
  )
  expect(started).toMatchObject({ ok: true })
  await flush()
}

beforeEach(() => {
  forgetConsultLeadDelivery(LEAD)
  rig = createConsultRig({ savedPeers: [NEON, FABLE], budget: 10 })
  service = createConsultService(rig.ports)
})

describe('rewind', () => {
  it('cancels the consult and debate in flight first, then retires only the peers whose cards were cut (SC-39)', async () => {
    await consult('fable', 'early question')
    rig.answer('peer-1', replied('fable early answer'))
    await flush()
    await rig.ownerMessage('turn 4')
    const cutItemId = rig.leadJournal.items().at(-1)?.itemId ?? ''
    await consult('neon', 'later question')
    rig.answer('peer-2', replied('neon later answer'))
    await flush()
    await consult('neon', 'still running')
    expect(rig.pendingTurns.map((turn) => turn.request.sessionId)).toEqual(['peer-2'])
    const debate = await service.debateStart(
      {
        envelope: envelope(),
        leadSessionId: LEAD,
        peer: { kind: 'name', name: 'fable' },
        topic: 'caches'
      },
      owner
    )
    expect(debate).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(rig.pendingTurns).toHaveLength(2))

    const lifecycle = createConsultSessionLifecycle(service)
    const rewind = await lifecycle.beforeRewind(LEAD, cutItemId)

    expect(rig.pendingTurns).toEqual([])
    expect(rig.cards().find((card) => card.brief === 'still running')?.state).not.toBe('running')
    expect(rig.debateRounds()[0]?.state).toBe('stopped')
    expect(rig.records.get(LEAD)?.debate).toBeUndefined()
    expect(rig.closed).toEqual([])

    queueLeadNote(LEAD, 'consult:cut', 'a reply from the cut branch')
    await rewind.afterRewind()

    const next = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'go on' }]
    }
    expect(
      attachConsultContext({ sessionId: LEAD, journal: rig.leadJournal, fence: 1 }, next, next, {
        clientMessageId: 'sent-1'
      })
    ).toBeNull()
    expect(rig.closed).toEqual(['peer-2'])
    expect(rig.records.get('peer-2')?.peerOf?.retiredAt).not.toBeNull()
    expect(rig.records.get('peer-1')?.peerOf?.retiredAt).toBeNull()
  })
})

describe('fork', () => {
  function item(
    itemId: string,
    body: AgentJournalItemBody,
    sequence: number
  ): AgentJournalRenderItem {
    return {
      itemId,
      revision: 1,
      sequence,
      observedAt: sequence,
      body,
      turnScope: { kind: 'turn', turnItemId: 't' }
    }
  }
  const card: AgentJournalItemBody = {
    kind: 'peer-card',
    consultId: 'c1',
    peerSessionId: 'peer-1',
    peer: PEER_OF.peer,
    askedBy: 'lead',
    brief: 'b',
    debate: null,
    state: 'replied',
    activity: null,
    reply: 'r',
    failure: null,
    usage: null,
    modelChangedFrom: null,
    startedAt: 1,
    finishedAt: 2
  }
  const openPoint: AgentJournalItemBody = {
    kind: 'open-point',
    openPointId: 'op1',
    peerName: 'neon',
    text: 'watcher?',
    source: 'lead',
    sourceItemId: null,
    state: 'open',
    resolvedAt: null,
    deliveredToLead: false
  }
  const sourceItems = [
    item('quirky:u1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }, 1),
    item('quirky:card', card, 2),
    item(agentJournalItemKey(openPointIdentity('op1')), openPoint, 3),
    item(
      'quirky:u2',
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'fork here' }] },
      4
    ),
    item(
      'quirky:running-card',
      { ...card, consultId: 'c3', state: 'running', reply: null, finishedAt: null },
      5
    ),
    item(
      'quirky:u3',
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'later' }] },
      6
    ),
    item('quirky:late-card', { ...card, consultId: 'c2' }, 7)
  ]

  it('copies consult items through the fork turn with fork-scoped identities, settling running ones (SC-40)', () => {
    const copied = forkedConsultItems(sourceItems, 'quirky:u2', 'fork-1')

    expect(copied.map((each) => each.body.kind)).toEqual(['peer-card', 'open-point', 'peer-card'])
    expect(copied[2]?.body).toMatchObject({ state: 'failed', failure: { reason: 'stopped' } })
    expect(copied[0]?.identity).toEqual({
      provider: 'quirky',
      clientMessageId: 'fork:fork-1:quirky:card'
    })
    expect(copied[1]?.body).toMatchObject({ openPointId: 'op1:fork:fork-1', text: 'watcher?' })
    expect(copied[1]?.identity).toEqual(openPointIdentity('op1:fork:fork-1'))
    expect(copied.every((each) => each.turnScope?.kind === 'thread')).toBe(true)
  })

  async function fork(
    canCopy: boolean
  ): Promise<StructuredAgentSessionForkCreateInput | undefined> {
    const created: StructuredAgentSessionForkCreateInput[] = []
    const source = record(LEAD, {
      debate: {
        debateId: 'd1',
        peerKey: 'saved:neon-id',
        topic: 't',
        round: 1,
        rounds: 3,
        phase: 'peer-turn',
        wrapUp: false,
        startedAt: 1
      }
    })
    const result = await forkStructuredAgentSession(
      {
        record: () => source,
        isWorking: async () => false,
        canCopy: () => canCopy,
        copy: async () => ({ providerSessionId: 'copied' }),
        discardCopy: async () => true,
        history: async () => sourceItems,
        create: async (input) => {
          created.push(input)
        },
        exists: () => true,
        rename: async () => undefined,
        newSessionId: () => 'fork-1',
        warn: () => undefined
      },
      { sessionId: LEAD, fromItemId: 'quirky:u2' }
    )
    expect(result).toEqual({ ok: true, sessionId: 'fork-1' })
    return created[0]
  }

  it('keeps the cards in a native copy and carries no debate or peer into the fork (SC-40)', async () => {
    const copied = await fork(true)
    const seeded = await fork(false)

    expect(copied?.openingItems.map((each) => each.body.kind)).toEqual([
      'fork',
      'peer-card',
      'open-point',
      'peer-card'
    ])
    expect(copied?.seed).toBeUndefined()
    expect(seeded?.seed).not.toHaveProperty('debate')
    expect(seeded?.seed).not.toHaveProperty('peerOf')
    // both branches keep the same cards: those through the end of the fork turn
    const seededCards = seeded?.openingItems.filter((each) => each.body.kind === 'peer-card')
    expect(seededCards?.map((each) => each.body)).toEqual(
      copied?.openingItems.filter((each) => each.body.kind === 'peer-card').map((each) => each.body)
    )
    expect(service.engine.registry.livePeers('fork-1')).toEqual([])
  })
})

describe('peer tab close', () => {
  function closingHost(peerOf?: AgentSessionPeerOf) {
    const closed: string[] = []
    const leadClosed = vi.fn<ConsultSessionLifecycle['leadClosed']>(async () => undefined)
    const host: ChatTabCloseHost = {
      deps: {
        store: { getRecord: () => (peerOf ? { peerOf } : {}) },
        logger: { warn: vi.fn() }
      },
      consultLifecycle: {
        beforeRewind: vi.fn(),
        leadClosed,
        replacement: NOTHING_WORKS,
        debateRunning: () => false
      }
    }
    const close = async (sessionId: string): Promise<void> => {
      closed.push(sessionId)
    }
    return { host, closed, leadClosed, close }
  }

  it('hides a live peer tab without ending its session or stopping its turn (SC-14)', async () => {
    const { host, closed, leadClosed, close } = closingHost(PEER_OF)

    await endClosedChatTabSession(host, 'peer-1', 'user-close', close)

    expect(closed).toEqual([])
    expect(leadClosed).not.toHaveBeenCalled()
  })

  it("closes a lead's session and stops its consults, and a retired peer's like any chat", async () => {
    const lead = closingHost()
    const retired = closingHost({ ...PEER_OF, retiredAt: 5 })
    const retiring = closingHost(PEER_OF)

    await endClosedChatTabSession(lead.host, LEAD, 'user-close', lead.close)
    await endClosedChatTabSession(retired.host, 'peer-1', 'user-close', retired.close)
    // retiring a peer stops its child with an evict while its record is still live
    await endClosedChatTabSession(retiring.host, 'peer-1', 'evict', retiring.close)

    expect(lead.closed).toEqual([LEAD])
    expect(lead.leadClosed).toHaveBeenCalledWith(LEAD, expect.any(Promise))
    expect(retired.closed).toEqual(['peer-1'])
    expect(retired.leadClosed).not.toHaveBeenCalled()
    expect(retiring.closed).toEqual(['peer-1'])
  })

  it("tells a closed lead's consults when its session is gone, even if closing it failed", async () => {
    const { host, leadClosed } = closingHost()
    const events: string[] = []
    leadClosed.mockImplementation(async (_sessionId, ended) => {
      events.push('closing')
      await ended
      events.push('told')
    })

    const closing = endClosedChatTabSession(host, LEAD, 'user-close', async () => {
      await flush()
      events.push('gone')
      throw new Error('could not close')
    })
    await expect(closing).rejects.toThrow('could not close')
    await flush()

    expect(events).toEqual(['closing', 'gone', 'told'])
  })

  it('keeps the session of a closed peer tab, so the next consult reuses it (SC-17)', async () => {
    await consult('neon', 'first')
    rig.answer('peer-1', replied('one'))
    await flush()
    const { host, close } = closingHost()
    host.deps.store.getRecord = (sessionId) => rig.records.get(sessionId) ?? null

    await endClosedChatTabSession(host, 'peer-1', 'user-close', close)
    await consult('neon', 'follow-up')

    expect(rig.pendingTurns.map((turn) => turn.request.sessionId)).toEqual(['peer-1'])
    expect(rig.created).toEqual(['peer-1'])
  })
})

describe('peer records stay out of other session surfaces', () => {
  const records = new Map([
    [LEAD, record(LEAD)],
    ['peer-1', record('peer-1', { peerOf: PEER_OF })],
    ['retired-peer', record('retired-peer', { peerOf: { ...PEER_OF, retiredAt: 3 } })]
  ])
  const getRecord = (sessionId: string): AgentSessionRecord | null => records.get(sessionId) ?? null

  function summary(sessionId: string): AgentSessionStatusSummary {
    return {
      sessionId,
      workspaceId: 'workspace-1',
      agent: 'claude',
      status: null,
      latestPrompt: '',
      updatedAt: 1
    }
  }

  it('drops peer sessions from the status feed that session lists read', () => {
    const seen: AgentSessionStatusEvent[] = []
    const subscriber = withoutPeerStatus(
      { id: 'sidebar', emit: (event) => seen.push(event) },
      { getRecord }
    )

    subscriber.emit({
      type: 'snapshot',
      sessions: [summary(LEAD), summary('peer-1'), summary('retired-peer')],
      namingActiveSessionIds: [LEAD, 'peer-1']
    })
    subscriber.emit({ type: 'status', session: summary('peer-1') })
    subscriber.emit({ type: 'status', session: summary(LEAD) })

    expect(seen).toEqual([
      { type: 'snapshot', sessions: [summary(LEAD)], namingActiveSessionIds: [LEAD] },
      { type: 'status', session: summary(LEAD) }
    ])
  })

  it('publishes no sidebar row for a peer session', () => {
    const published: string[] = []
    const forgotten: string[] = []
    const sink = withoutPeerRows(
      {
        publish: (_summary, subject) => published.push(subject.sessionId),
        forget: (subject) => forgotten.push(subject.sessionId)
      },
      getRecord
    )
    const subject = (sessionId: string): AgentStatusStructuredSessionSubject => ({
      kind: 'structured-session',
      sessionId,
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'folder'
    })

    sink?.publish(summary('peer-1'), subject('peer-1'))
    sink?.publish(summary(LEAD), subject(LEAD))
    sink?.forget(subject('peer-1'))

    expect(published).toEqual([LEAD])
    expect(forgotten).toEqual(['peer-1'])
  })

  it('lists no chat tab for a peer session, open or not', () => {
    const surface = createStructuredAgentSessionTabSurface(
      {
        deps: {
          logger: createStructuredAgentSessionLogger(),
          store: {
            setSessionTabVisibility: async () => undefined,
            getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] }),
            getSessionTabId: () => null,
            showSessionTabs: async () => undefined,
            getRecord
          }
        },
        restartResume: { dismiss: async () => 0 }
      },
      new Map(
        [LEAD, 'peer-1'].map((sessionId) => [
          sessionId,
          { params: { location: { workspaceId: 'workspace-1' }, provider: 'claude' } }
        ])
      ),
      () => undefined
    )
    surface.markUnopened('retired-peer')

    expect(surface.listSessionTabs().map((tab) => tab.sessionId)).toEqual([LEAD])
  })

  it('still settles peer leases on restart', async () => {
    const unreconciled = (sessionId: string, peerOf?: AgentSessionPeerOf): AgentSessionRecord => {
      const base = record(sessionId, peerOf ? { peerOf } : {})
      return { ...base, lease: { ...base.lease, unreconciled: true } }
    }
    const pending = [unreconciled(LEAD), unreconciled('peer-1', PEER_OF)]

    const probes = await collectAgentSessionRestartProbes(
      {
        listRecords: () => pending,
        getRecord: (sessionId) => pending.find((each) => each.sessionId === sessionId) ?? null
      },
      { probe: async () => ({ outcome: 'pid-absent' }), now: 1 }
    )

    expect([...probes.keys()]).toEqual([LEAD, 'peer-1'])
  })
})
