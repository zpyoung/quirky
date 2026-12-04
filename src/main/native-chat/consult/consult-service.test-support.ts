// A host for consult-service tests: an in-memory record store and lead journal, peers created on
// demand, and every peer turn answered by the test through `peerTurns`.

import { vi } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session-turn-completion-wire'
import type { SavedPeer } from '../../../shared/consult/consult-saved-peer'
import type { ConsultHostPorts } from './consult-host-ports'
import type { ConsultJournal } from './consult-journal-writer'
import type { PeerTurnRequest, PeerTurnResult } from './peer-turn-runner'

export const LEAD = 'lead-session'

type PendingTurn = {
  request: PeerTurnRequest
  resolve: (result: PeerTurnResult) => void
}

export function replied(reply: string): PeerTurnResult {
  return { state: 'replied', reply, usage: { inputTokens: 10, outputTokens: 5, costUsd: null } }
}

export function failed(reason: 'rate-limited' | 'crashed'): PeerTurnResult {
  return {
    state: 'failed',
    reply: null,
    usage: null,
    failure: { reason, detail: reason, resetsAt: null }
  }
}

function record(sessionId: string, fields: Partial<AgentSessionRecord>): AgentSessionRecord {
  // SAFETY: tests read only the fields the consult service reads.
  return {
    sessionId,
    provider: 'claude',
    location: { workspaceId: 'workspace-1', workspaceKind: 'git' },
    lease: { runtimeFence: 1 },
    ...fields
  } as unknown as AgentSessionRecord
}

export function createConsultRig(options: { savedPeers?: SavedPeer[]; budget?: number } = {}) {
  const records = new Map<string, AgentSessionRecord>([[LEAD, record(LEAD, {})]])
  const journals = new Map<string, AgentJournalRenderItem[]>()
  const pendingTurns: PendingTurn[] = []
  const completionListeners = new Set<(event: AgentSessionTurnCompletionEvent) => void>()
  const created: string[] = []
  const closed: string[] = []
  const leadSends: string[] = []
  let sequence = 0
  let now = 1_000
  let working = false
  let runningLeadTurn: string | null = null

  const journal = (
    sessionId: string
  ): ConsultJournal & { items: () => AgentJournalRenderItem[] } => ({
    items: () => journals.get(sessionId) ?? [],
    appendItem: async (identity, body, appendOptions) => {
      const items = journals.get(sessionId) ?? []
      const itemId = agentJournalItemKey(identity)
      const index = items.findIndex((item) => item.itemId === itemId)
      sequence += 1
      const item: AgentJournalRenderItem = {
        itemId,
        revision: sequence,
        body,
        sequence: index === -1 ? sequence : (items[index]?.sequence ?? sequence),
        observedAt: now,
        turnScope: appendOptions.turnScope
      }
      journals.set(sessionId, index === -1 ? [...items, item] : items.with(index, item))
    },
    snapshot: () => ({ items: journals.get(sessionId) ?? [] }),
    itemBody: (itemId) => journals.get(sessionId)?.find((item) => item.itemId === itemId)?.body,
    runningTurn: () => (runningLeadTurn ? { item: { itemId: runningLeadTurn } } : null)
  })

  const ports: ConsultHostPorts = {
    now: () => now,
    randomId: () => `id-${(sequence += 1)}`,
    logger: { warn: vi.fn(), error: vi.fn() },
    store: {
      getRecord: (sessionId) => records.get(sessionId) ?? null,
      listRecords: () => [...records.values()],
      transitionHandoff: async (sessionId, transition) => {
        const next = transition(records.get(sessionId) ?? record(sessionId, {}))
        records.set(sessionId, next)
        return next
      }
    },
    journal: async (sessionId) => journal(sessionId),
    fence: () => 1,
    turns: {
      send: vi.fn(async (_caller, message) => {
        const text = message.body.blocks.flatMap((block) =>
          block.type === 'text' ? [block.text] : []
        )
        leadSends.push(text.join('\n'))
        return {
          ok: true as const,
          value: { clientMessageId: `send-${leadSends.length}`, submission: undefined }
        }
      }) as unknown as ConsultHostPorts['turns']['send'],
      waitForSendSettlement:
        vi.fn() as unknown as ConsultHostPorts['turns']['waitForSendSettlement'],
      subscribe: async () => () => undefined,
      subscribeTurnCompletions: ({ emit }) => {
        completionListeners.add(emit)
        return () => completionListeners.delete(emit)
      },
      journalSnapshot: async () => ({ items: [], submissions: [] }),
      cancelTurn: async () => undefined,
      fence: () => 1
    },
    isWorking: async () => working,
    settings: () => ({
      consultPeers: options.savedPeers ?? [],
      consultBudgetPerMessage: options.budget ?? 3
    }),
    availability: (agent) =>
      agent === 'codex' ? { agent, state: 'refused', reason: 'not-installed' } : null,
    createPeer: async ({ peerOf, workspaceId }) => {
      const sessionId = `peer-${created.length + 1}`
      created.push(sessionId)
      records.set(sessionId, record(sessionId, { peerOf, location: { workspaceId } as never }))
      return { ok: true, sessionId }
    },
    closePeerChild: async (sessionId) => {
      closed.push(sessionId)
    },
    stateDirectory: () => '/tmp/consult-rig'
  }

  return {
    ports,
    records,
    created,
    closed,
    leadSends,
    pendingTurns,
    leadJournal: journal(LEAD),
    addRecord: (sessionId: string, fields: Partial<AgentSessionRecord>) =>
      records.set(sessionId, record(sessionId, fields)),
    ownerMessage: async (text: string) =>
      journal(LEAD).appendItem(
        { provider: 'quirky', clientMessageId: `owner-${(sequence += 1)}` },
        {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text }]
        } satisfies AgentJournalItemBody,
        { fence: 1, turnScope: { kind: 'thread' } }
      ),
    setWorking: (value: boolean) => {
      working = value
    },
    setRunningLeadTurn: (itemId: string | null) => {
      runningLeadTurn = itemId
    },
    advance: (ms: number) => {
      now += ms
    },
    completeLeadTurn: (outcome: 'success' | 'cancellation') =>
      completionListeners.forEach((emit) =>
        emit({
          type: 'completion',
          completion: {
            scope: { hostId: 'local', workspaceId: 'workspace-1' } as never,
            sessionId: LEAD,
            turnId: 'lead-turn',
            outcome,
            completedAt: now
          }
        })
      ),
    /** Answers the oldest peer turn still waiting for `peerSessionId`. */
    answer: (peerSessionId: string, result: PeerTurnResult) => {
      const index = pendingTurns.findIndex((turn) => turn.request.sessionId === peerSessionId)
      const [turn] = pendingTurns.splice(index, 1)
      if (!turn) {
        throw new Error(`no turn waits for ${peerSessionId}`)
      }
      turn.resolve(result)
    },
    cards: () =>
      journal(LEAD)
        .items()
        .flatMap((item) => (item.body.kind === 'peer-card' ? [item.body] : [])),
    openPoints: () =>
      journal(LEAD)
        .items()
        .flatMap(({ itemId, body }) => (body.kind === 'open-point' ? [{ itemId, body }] : []))
  }
}

export type ConsultRig = ReturnType<typeof createConsultRig>

/** What the mocked `runPeerTurn` does: park the request until the test answers it. */
export function parkPeerTurn(rig: () => ConsultRig) {
  return (request: PeerTurnRequest): Promise<PeerTurnResult> =>
    new Promise((resolve) => {
      const turn: PendingTurn = { request, resolve }
      rig().pendingTurns.push(turn)
      request.stop?.addEventListener('abort', () => {
        const index = rig().pendingTurns.indexOf(turn)
        if (index !== -1) {
          rig().pendingTurns.splice(index, 1)
          resolve({
            state: 'incomplete',
            reply: 'partial',
            usage: null,
            failure: { reason: 'stopped', detail: 'Stopped.', resetsAt: null }
          })
        }
      })
    })
}

export async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve()
  }
}
