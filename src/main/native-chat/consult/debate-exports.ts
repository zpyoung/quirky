import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import type { ConsultService, ConsultOwnerTransport } from './consult-service-contract'
import type { ConsultEngine } from './consult-runs'
import type { DebateRunner } from './debate-runner'
import { refusal } from './consult-model'

type ExportParams = Parameters<ConsultService['debateExport']>[0]

export function debateExports(
  engine: ConsultEngine,
  debates: DebateRunner
): Pick<ConsultService, 'debateDestinations' | 'debateExport'> {
  const { ports } = engine
  const saving = new Set<string>()

  async function saveClosingRound(
    params: ExportParams,
    transport: ConsultOwnerTransport
  ): ReturnType<ConsultService['debateExport']> {
    const { leadSessionId, debateId, envelope, destination, title, context, summary, openPoints } =
      params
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
      return refusal('conflict', 'This debate has already been saved.')
    }
    const lead = ports.store.getRecord(params.leadSessionId)
    if (!lead) {
      return refusal('not-found', 'No such chat.')
    }
    const workspaceId = lead.location.workspaceId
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
    let reference: string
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
      reference = saved.reference
    } catch {
      // A plugin failure can include private fields. Only show the host's own error.
      return refusal(
        'unavailable',
        'Save was not confirmed. Check the destination before retrying.'
      )
    }
    await engine.writer.revise(params.leadSessionId, closing.itemId, {
      ...round,
      decision: { state: 'saved', decisionId: reference, reason: null }
    })
    return { ok: true, reference }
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
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      if (saving.has(params.debateId)) {
        return refusal('conflict', 'That debate is already being saved.')
      }
      saving.add(params.debateId)
      try {
        return await saveClosingRound(params, transport)
      } finally {
        saving.delete(params.debateId)
      }
    }
  }
}
