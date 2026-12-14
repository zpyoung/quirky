// A host for consult-service tests: an in-memory record store and lead journal, peers created on
// demand, and every peer turn answered by the test through `peerTurns`.

import { vi } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session-record'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session-turn-completion-wire'
import type { SavedPeer } from '../../../shared/consult/consult-saved-peer'
import type { ConsultHostPorts } from './consult-host-ports'
import type { ConsultJournal } from './consult-journal-writer'
import type { ConsultLeadDeliveryContext } from './consult-lead-delivery'
import type { PeerTurnRequest, PeerTurnResult } from './peer-turn-runner'
import type { ConsultRecord } from './peer-session-registry'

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

export function location(
  fields: Partial<AgentSessionExecutionLocation> = {}
): AgentSessionExecutionLocation {
  return {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'workspace-1',
    workspaceKind: 'git-worktree',
    ...fields
  }
}

function record(sessionId: string, fields: Partial<ConsultRecord>): ConsultRecord {
  return { sessionId, provider: 'claude', location: location(), ...fields }
}

export function createConsultRig(
  options: { savedPeers?: SavedPeer[]; budget?: number; debateDefaultRounds?: number } = {}
) {
  const records = new Map<string, ConsultRecord>([[LEAD, record(LEAD, {})]])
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
  let decisionUnavailable: string | null = null
  const savedDecisions: { workspaceId: string; title: string }[] = []

  const journal = (
    sessionId: string
  ): ConsultJournal &
    ConsultLeadDeliveryContext['journal'] & { items: () => AgentJournalRenderItem[] } => ({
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
    visitItems: (visit) =>
      (journals.get(sessionId) ?? []).forEach((item) =>
        visit(item.itemId, item.sequence, item.body)
      ),
    item: (itemId) => journals.get(sessionId)?.find((item) => item.itemId === itemId) ?? null,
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
      updatePeerOf: async (sessionId, update) => {
        const current = records.get(sessionId)
        if (current?.peerOf) {
          records.set(sessionId, { ...current, peerOf: update(current.peerOf) })
        }
      },
      updateDebate: async (sessionId, debate) => {
        const current = records.get(sessionId)
        if (current) {
          const { debate: _previous, ...rest } = current
          records.set(sessionId, debate ? { ...rest, debate } : rest)
        }
      }
    },
    journal: async (sessionId) => journal(sessionId),
    fence: () => 1,
    turns: {
      sendTurn: async ({ turn }) => {
        const text = turn.body.blocks.flatMap((block) =>
          block.type === 'text' ? [block.text] : []
        )
        leadSends.push(text.join('\n'))
        return { kind: 'sent', clientMessageId: `send-${leadSends.length}`, submission: undefined }
      },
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
      consultBudgetPerMessage: options.budget ?? 3,
      debateDefaultRounds: options.debateDefaultRounds
    }),
    availability: (agent) =>
      agent === 'codex' ? { agent, state: 'refused', reason: 'not-installed' } : null,
    createPeer: async ({ peerOf, workspaceId }) => {
      const sessionId = `peer-${created.length + 1}`
      created.push(sessionId)
      records.set(sessionId, record(sessionId, { peerOf, location: location({ workspaceId }) }))
      return { ok: true, sessionId }
    },
    closePeerChild: async (sessionId) => {
      closed.push(sessionId)
    },
    consultExports: () => undefined,
    decisions: {
      unavailableReason: async () => decisionUnavailable,
      create: async ({ workspaceId, title }) => {
        savedDecisions.push({ workspaceId, title })
        return { decisionId: `D-${savedDecisions.length}` }
      }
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
    savedDecisions,
    setDecisionUnavailable: (reason: string | null) => {
      decisionUnavailable = reason
    },
    debateRounds: () =>
      journal(LEAD)
        .items()
        .flatMap((item) => (item.body.kind === 'debate-round' ? [item.body] : [])),
    addRecord: (sessionId: string, fields: Partial<ConsultRecord>) =>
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
            scope: location(),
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
