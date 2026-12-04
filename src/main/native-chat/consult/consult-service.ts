// The host side of `agentSession.consult.*`: one method per RPC, each checking who may call it
// before the consult runs own the work. Debates are not served by this service yet.

import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import { parsePeerMentions } from '../../../shared/consult/consult-peer-mention'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { openPointIdentity } from '../../../shared/consult/consult-journal-items'
import type { ConsultHostPorts } from './consult-host-ports'
import { consultRoster, savedPeersFrom } from './consult-peer-roster'
import { refusal, type Consult, type Refusal } from './consult-model'
import { ConsultEngine } from './consult-runs'
import { waitForConsultEnvelope } from './consult-wait-envelope'
import type { ConsultCaller, ConsultService } from './consult-service-contract'

const MARK_OPEN_TEXT_CHARS = 300

function debatesUnavailable(): Promise<Refusal> {
  return Promise.resolve(refusal('unavailable', 'Debates are not available on this host yet.'))
}

/** The consult service and the seams the debate runner and the session lifecycle hooks build on. */
export type HostConsultService = ConsultService & {
  engine: ConsultEngine
  /** Stops every consult in flight for a lead, as a rewind needs before it runs. */
  cancelInFlight: (leadSessionId: string) => Promise<void>
}

export function createConsultService(ports: ConsultHostPorts): HostConsultService {
  const engine = new ConsultEngine(ports)

  const ownedConsult = (
    leadSessionId: string,
    consultId: string
  ): { ok: true; consult: Consult } | Refusal => {
    const consult = engine.consults.get(consultId)
    return consult && consult.leadSessionId === leadSessionId
      ? { ok: true, consult }
      : refusal('not-found', 'No such consult in this chat.')
  }

  /** Owner callers, or the lead itself for a consult it started. */
  const mayActOn = (caller: ConsultCaller, consult: Consult): boolean =>
    caller.kind === 'owner' || consult.askedBy === 'lead'

  const service: HostConsultService = {
    engine,

    cancelInFlight: async (leadSessionId) => {
      for (const consult of engine.consults.values()) {
        if (consult.leadSessionId === leadSessionId) {
          consult.runs.forEach((run) => run.stop?.abort())
        }
      }
    },

    start: async (params, caller) => {
      if (caller.kind !== 'agent') {
        return refusal('conflict', 'Only the chat itself starts a consult; the owner uses @@.')
      }
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      const replayed = engine.replayed(params.leadSessionId, params.envelope.clientOperationId)
      if (replayed) {
        return { ok: true, consultId: replayed }
      }
      const peers = engine.resolvePeers(params.peers)
      if (!peers.ok) {
        return peers
      }
      const consult = engine.begin({
        leadSessionId: params.leadSessionId,
        operationId: params.envelope.clientOperationId,
        askedBy: 'lead',
        brief: params.brief,
        peers: peers.peers,
        fresh: params.fresh === true,
        effort: params.effort ?? null,
        turnScope: await engine.writer.leadTurnScope(params.leadSessionId)
      })
      await engine.startLeadConsult(consult)
      return { ok: true, consultId: consult.consultId }
    },

    wait: async (params, caller) => {
      const consult = engine.consults.get(params.consultId)
      if (!consult) {
        return refusal('not-found', 'No such consult.')
      }
      if (caller.kind === 'agent') {
        const refused = engine.callerRefusal(caller, consult.leadSessionId)
        if (refused) {
          return refused
        }
      }
      return { ok: true, ...(await waitForConsultEnvelope(consult, params.chunkMs, ports.now)) }
    },

    openPoint: async (params, caller) => {
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      const openPointId = ports.randomId()
      await engine.writer.writeOpenPoint(
        params.leadSessionId,
        {
          kind: 'open-point',
          openPointId,
          peerName: params.peer,
          text: params.text,
          source: caller.kind === 'owner' ? 'owner' : 'lead',
          sourceItemId: null,
          state: 'open',
          resolvedAt: null,
          deliveredToLead: false
        },
        await engine.writer.leadTurnScope(params.leadSessionId)
      )
      return { ok: true, openPointId }
    },

    ownerSend: async (params, caller) => {
      if (caller.kind !== 'owner') {
        return refusal('conflict', 'Only the owner sends @@ messages.')
      }
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      const replayed = engine.replayed(params.leadSessionId, params.envelope.clientOperationId)
      if (replayed) {
        return { ok: true, consultId: replayed }
      }
      const names = [...new Set(parsePeerMentions(params.text).mentions.map((each) => each.token))]
      if (names.length === 0) {
        return refusal('peer-unknown', 'The message names no peer.')
      }
      const peers = engine.resolvePeers(names.map((name) => ({ kind: 'name' as const, name })))
      if (!peers.ok) {
        return peers
      }
      const consult = engine.begin({
        leadSessionId: params.leadSessionId,
        operationId: params.envelope.clientOperationId,
        askedBy: 'owner',
        brief: params.text,
        peers: peers.peers,
        fresh: false,
        effort: null,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        owner: {
          text: params.text,
          images: params.images ?? [],
          delivered: false
        }
      })
      // Owner consults are not charged, but they reset the lead's count, as any owner message does.
      void engine.leadQueue.whenIdle(params.leadSessionId, async () => {
        engine.launch(consult, [])
      })
      return { ok: true, consultId: consult.consultId }
    },

    retry: async (params, caller) => {
      if (caller.kind === 'agent') {
        return refusal('conflict', 'Only the owner retries a peer.')
      }
      const owned = ownedConsult(params.leadSessionId, params.consultId)
      if (!owned.ok) {
        return owned
      }
      const run = owned.consult.runs.get(params.peerKey)
      if (!run || run.stop || run.card?.state === 'running' || run.card?.state === 'replied') {
        return refusal('conflict', 'That peer has nothing to retry.')
      }
      owned.consult.status = 'running'
      // A Retry is free: it is never charged.
      run.charge = null
      void engine.runPeer(owned.consult, run)
      return { ok: true }
    },

    stopPeer: async (params, caller) => {
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      const owned = ownedConsult(params.leadSessionId, params.consultId)
      if (!owned.ok) {
        return owned
      }
      if (!mayActOn(caller, owned.consult)) {
        return refusal('conflict', 'The chat can stop only consults it started.')
      }
      owned.consult.runs.get(params.peerKey)?.stop?.abort()
      return { ok: true }
    },

    startFresh: async (params, caller) => {
      if (caller.kind === 'agent') {
        return refusal('conflict', 'The chat starts fresh with consult --fresh.')
      }
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      const live = engine.registry.findLive(params.leadSessionId, params.peerKey)
      if (live) {
        for (const consult of engine.consults.values()) {
          consult.runs.forEach((run) => {
            if (run.sessionId === live.sessionId) {
              run.stop?.abort()
            }
          })
        }
        await engine.registry.retire(live.sessionId)
      }
      return { ok: true }
    },

    markOpen: async (params, caller) => {
      if (caller.kind === 'agent') {
        return refusal('conflict', 'The chat records open points with consult open-point.')
      }
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      const item = await engine.writer.readItem(params.leadSessionId, params.peerCardItemId)
      if (item?.body.kind !== 'peer-card') {
        return refusal('not-found', 'No such peer card in this chat.')
      }
      const card = item.body
      const openPointId = ports.randomId()
      await engine.writer.writeOpenPoint(params.leadSessionId, {
        kind: 'open-point',
        openPointId,
        peerName: card.peer.name,
        text: params.text ?? (card.reply ?? card.brief).slice(0, MARK_OPEN_TEXT_CHARS),
        source: 'owner',
        sourceItemId: item.itemId,
        state: 'open',
        resolvedAt: null,
        deliveredToLead: false
      })
      return { ok: true, openPointId }
    },

    resolve: async (params, caller) => {
      if (caller.kind === 'agent') {
        return refusal('conflict', 'Only the owner resolves open points.')
      }
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      const itemId = agentJournalItemKey(openPointIdentity(params.openPointId))
      const item = await engine.writer.readItem(params.leadSessionId, itemId)
      if (item?.body.kind !== 'open-point') {
        return refusal('not-found', 'No such open point in this chat.')
      }
      if (item.body.state !== 'open') {
        return item.body.state === params.resolution
          ? { ok: true }
          : refusal('conflict', 'That open point is already resolved.')
      }
      await engine.writer.revise(params.leadSessionId, itemId, {
        ...item.body,
        state: params.resolution,
        resolvedAt: ports.now(),
        deliveredToLead: false
      })
      return { ok: true }
    },

    continueToLead: async (params, caller) => {
      if (caller.kind === 'agent') {
        return refusal('conflict', 'Only the owner continues to the lead.')
      }
      const owned = ownedConsult(params.leadSessionId, params.consultId)
      if (!owned.ok) {
        return owned
      }
      const { consult } = owned
      if (!consult.owner || consult.owner.delivered || consult.status !== 'done') {
        return refusal('conflict', 'That consult is not waiting to continue.')
      }
      await engine.deliverOwnerConsult(consult)
      return { ok: true }
    },

    debateStart: debatesUnavailable,
    debateControl: debatesUnavailable,
    debateSaveDecision: debatesUnavailable,

    roster: async (params, caller) => {
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      return {
        ok: true,
        peers: consultRoster(savedPeersFrom(ports.settings()), ports.availability)
      }
    }
  }
  return service
}
