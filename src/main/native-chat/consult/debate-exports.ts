import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import type { ConsultCaller, ConsultService } from './consult-service-contract'
import type { ConsultEngine } from './consult-runs'
import type { DebateRunner } from './debate-runner'
import { refusal, type Refusal } from './consult-model'

type Selection = { leadSessionId: string; debateId: string }
type Persist = (workspaceId: string) => Promise<{ decisionId: string } | Refusal>

export function debateExports(
  engine: ConsultEngine,
  debates: DebateRunner
): Pick<ConsultService, 'debateDestinations' | 'debateExport' | 'debateSaveDecision'> {
  const { ports } = engine
  const saving = new Set<string>()

  async function save(params: Selection, caller: ConsultCaller, persist: Persist) {
    if (caller.kind !== 'owner') {
      return refusal('conflict', 'Only the owner can save a debate.')
    }
    const refused = engine.callerRefusal(caller, params.leadSessionId)
    if (refused) {
      return refused
    }
    if (saving.has(params.debateId)) {
      return refusal('conflict', 'That debate is already being saved.')
    }
    saving.add(params.debateId)
    try {
      return await saveClosingRound(params, persist)
    } finally {
      saving.delete(params.debateId)
    }
  }

  async function saveClosingRound(
    params: Selection,
    persist: Persist
  ): Promise<{ ok: true; decisionId: string } | Refusal> {
    if (debates.running(params.leadSessionId)?.debateId === params.debateId) {
      return refusal('conflict', 'The debate is still running.')
    }
    let closing: AgentJournalRenderItem | undefined
    for (const item of (await engine.writer.journal(params.leadSessionId)).snapshot().items) {
      if (
        item.body.kind === 'debate-round' &&
        item.body.debateId === params.debateId &&
        (closing?.body.kind !== 'debate-round' || item.body.round >= closing.body.round)
      ) {
        closing = item
      }
    }
    // a stopped debate's earlier rounds read finished too, so only its newest round decides
    if (closing?.body.kind !== 'debate-round' || closing.body.state !== 'finished') {
      return refusal('not-found', 'No finished debate with that id in this chat.')
    }
    const round = closing.body
    if (round.decision.state === 'saved') {
      return refusal('conflict', `Already saved as ${round.decision.decisionId ?? 'a decision'}.`)
    }
    const lead = ports.store.getRecord(params.leadSessionId)
    if (!lead) {
      return refusal('not-found', 'No such chat.')
    }
    const workspaceId = lead.location.workspaceId
    const result = await persist(workspaceId)
    if (!('decisionId' in result)) {
      return result
    }
    const { decisionId } = result
    await engine.writer.revise(params.leadSessionId, closing.itemId, {
      ...round,
      decision: { state: 'saved', decisionId, reason: null }
    })
    return { ok: true, decisionId }
  }

  return {
    debateDestinations: async ({ leadSessionId }, caller) => {
      if (caller.kind !== 'owner' || !caller.transport) {
        return refusal('conflict', 'Only the owner can choose a destination.')
      }
      const refused = engine.callerRefusal(caller, leadSessionId)
      if (refused) {
        return refused
      }
      const lead = ports.store.getRecord(leadSessionId)
      const registry = ports.consultExports()
      const destinations =
        lead && registry ? await registry.list(caller.transport, lead.location.workspaceId) : []
      return { ok: true, destinations }
    },
    debateExport: async (params, caller) => {
      const transport = caller.kind === 'owner' && caller.transport
      if (!transport) {
        return refusal('conflict', 'Only the owner can export a debate.')
      }
      const {
        leadSessionId,
        debateId,
        envelope,
        destination,
        title,
        context,
        summary,
        openPoints
      } = params
      const result = await save(params, caller, async (workspaceId) => {
        const registry = ports.consultExports()
        if (!registry) {
          return refusal('unavailable', 'The destination is unavailable.')
        }
        const checkSession = () => {
          const lead = ports.store.getRecord(leadSessionId)
          const tab = ports.store.getRecord(envelope.sessionId)
          if (
            !lead ||
            lead.peerOf ||
            lead.location.workspaceId !== workspaceId ||
            !tab ||
            (tab.sessionId !== leadSessionId && tab.peerOf?.leadSessionId !== leadSessionId) ||
            ports.turns.fence(envelope.sessionId) !== envelope.expectedRuntimeFence ||
            ports.consultExports() !== registry
          ) {
            throw new Error('scope_denied')
          }
        }
        try {
          const saved = await registry.save(
            transport,
            workspaceId,
            destination,
            leadSessionId,
            debateId,
            { title, context, summary, openPoints },
            checkSession
          )
          return { decisionId: saved.reference }
        } catch {
          // A plugin failure can include private fields. Only show the host's own error.
          return refusal(
            'unavailable',
            'Save was not confirmed. Check the destination before retrying.'
          )
        }
      })
      return result.ok ? { ok: true, reference: result.decisionId } : result
    },
    debateSaveDecision: (params, caller) =>
      save(params, caller, async (workspaceId) => {
        const reason = await ports.decisions
          .unavailableReason(workspaceId)
          .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
        if (reason !== null) {
          return refusal('unavailable', reason)
        }
        return ports.decisions.create({
          workspaceId,
          title: params.title,
          context: params.context,
          decision: params.decision,
          consequences: params.consequences
        })
      })
  }
}
