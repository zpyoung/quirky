// The host side of `agentSession.consult.*`: one method per RPC, each checking who may call it
// before the consult runs and the debate runner own the work.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import { parsePeerMentions } from '../../../shared/consult/consult-peer-mention'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { openPointIdentity } from '../../../shared/consult/consult-journal-items'
import { resolveDebateDefaultRounds } from '../../../shared/consult/consult-limits'
import { budgetQuestionItemId } from './consult-budget'
import { DebateRunner } from './debate-runner'
import { forgetConsultLeadDelivery } from './consult-lead-delivery'
import { answerHostQuestion } from './host-question-prompts'
import type { ConsultHostPorts } from './consult-host-ports'
import { consultRoster, savedPeersFrom } from './consult-peer-roster'
import { refusal, type Consult, type Refusal } from './consult-model'
import { ConsultEngine } from './consult-runs'
import { waitForConsultEnvelope } from './consult-wait-envelope'
import type { ConsultCaller, ConsultService } from './consult-service-contract'

const MARK_OPEN_TEXT_CHARS = 300

/** The consult service and the seams the debate runner and the session lifecycle hooks build on. */
export type HostConsultService = ConsultService & {
  engine: ConsultEngine
  debates: DebateRunner
  /** Stops every consult in flight for a lead, and its debate, as a rewind needs before it runs. */
  cancelInFlight: (leadSessionId: string) => Promise<void>
  /** Stops and forgets every consult of a lead whose chat closed, with its budget question and
   *  any `@@` still waiting for it. */
  closeLead: (leadSessionId: string) => Promise<void>
}

/** Resolves once no peer of the consult is still working. */
function runsSettled(consult: Consult): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if ([...consult.runs.values()].every((run) => run.stop === null)) {
        consult.changed.delete(check)
        resolve()
      }
    }
    consult.changed.add(check)
    check()
  })
}

const WAIT_NOT_YOURS = 'Only the chat that started a consult waits on it.'

export function createConsultService(ports: ConsultHostPorts): HostConsultService {
  const engine = new ConsultEngine(ports)
  const debates = new DebateRunner(engine)
  const debateStarts = new Map<string, string>()
  const savingDecisions = new Set<string>()

  const ownedConsult = (
    leadSessionId: string,
    consultId: string
  ): { ok: true; consult: Consult } | Refusal => {
    engine.sweep()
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
    debates,

    cancelInFlight: async (leadSessionId) => {
      await debates.stop(leadSessionId)
      const settling: Promise<void>[] = []
      for (const consult of engine.consults.values()) {
        if (consult.leadSessionId !== leadSessionId) {
          continue
        }
        if (consult.status === 'asking') {
          answerHostQuestion(leadSessionId, budgetQuestionItemId(consult.consultId), null)
        }
        consult.runs.forEach((run) => engine.stopRun(run))
        settling.push(runsSettled(consult))
      }
      await Promise.all(settling)
    },

    closeLead: async (leadSessionId) => {
      await service.cancelInFlight(leadSessionId)
      engine.forgetLead(leadSessionId)
      forgetConsultLeadDelivery(leadSessionId)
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
      if (caller.kind !== 'agent') {
        return refusal('conflict', WAIT_NOT_YOURS)
      }
      const refused = engine.callerRefusal(caller, caller.sessionId)
      if (refused) {
        return refused
      }
      engine.sweep()
      const consult = engine.consults.get(params.consultId)
      if (!consult) {
        return refusal(
          'not-found',
          `No consult ${params.consultId} on this host: it ended when Quirky restarted, or long ago.`
        )
      }
      if (consult.leadSessionId !== caller.sessionId || consult.askedBy !== 'lead') {
        return refusal('conflict', WAIT_NOT_YOURS)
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
      void engine.leadQueue
        .whenIdle(params.leadSessionId, async () => {
          // a chat closed while this waited has forgotten it
          if (engine.consults.get(consult.consultId) === consult) {
            engine.launch(consult, [])
          }
        })
        .catch((error: unknown) => engine.warn('an @@ message could not start', consult, error))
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
      owned.consult.settledAt = null
      // A Retry is free: it is never charged.
      run.charge = null
      run.stopRequested = false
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
      const run = owned.consult.runs.get(params.peerKey)
      if (run) {
        engine.stopRun(run)
      }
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
              engine.stopRun(run)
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

    debateStart: async (params, caller) => {
      if (caller.kind !== 'owner') {
        return refusal('conflict', 'Only the owner starts a debate.')
      }
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      const operation = `${params.leadSessionId}\u0000${params.envelope.clientOperationId}`
      const replayed = debateStarts.get(operation)
      if (replayed) {
        return { ok: true, debateId: replayed }
      }
      if (debates.running(params.leadSessionId)) {
        return refusal('conflict', 'A debate is already running in this chat.')
      }
      const peers = engine.resolvePeers([params.peer])
      if (!peers.ok) {
        return peers
      }
      const [peer] = peers.peers
      if (!peer) {
        return refusal('peer-unknown', 'The debate names no peer.')
      }
      const debateId = await debates.start({
        leadSessionId: params.leadSessionId,
        peer,
        topic: params.topic,
        rounds: params.rounds ?? resolveDebateDefaultRounds(ports.settings().debateDefaultRounds)
      })
      debateStarts.set(operation, debateId)
      return { ok: true, debateId }
    },

    debateControl: async (params, caller) => {
      if (caller.kind !== 'owner') {
        return refusal('conflict', 'Only the owner controls a debate.')
      }
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      if (debates.running(params.leadSessionId)?.debateId !== params.debateId) {
        return refusal('not-found', 'That debate is not running in this chat.')
      }
      return (await debates.control(params.leadSessionId, params.action))
        ? { ok: true }
        : refusal('conflict', 'The debate is past the point where that applies.')
    },

    debateSaveDecision: async (params, caller) => {
      if (caller.kind !== 'owner') {
        return refusal('conflict', 'Only the owner saves a debate as a decision.')
      }
      const refused = engine.callerRefusal(caller, params.leadSessionId)
      if (refused) {
        return refused
      }
      if (savingDecisions.has(params.debateId)) {
        return refusal('conflict', 'That debate is already being saved.')
      }
      savingDecisions.add(params.debateId)
      try {
        return await saveDebateDecision(params)
      } finally {
        savingDecisions.delete(params.debateId)
      }
    },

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
  /** Files the finished debate's decision once; its closing round item records the id. */
  async function saveDebateDecision(params: {
    leadSessionId: string
    debateId: string
    title: string
    context: string
    decision: string
    consequences: string
  }): Promise<{ ok: true; decisionId: string } | Refusal> {
    if (debates.running(params.leadSessionId)?.debateId === params.debateId) {
      return refusal('conflict', 'The debate is still running.')
    }
    let closing: AgentJournalRenderItem | undefined
    for (const item of (await engine.writer.journal(params.leadSessionId)).snapshot().items) {
      if (
        item.body.kind === 'debate-round' &&
        item.body.debateId === params.debateId &&
        (closing?.body.kind !== 'debate-round' || item.body.round > closing.body.round)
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
    const reason = await ports.decisions
      .unavailableReason(workspaceId)
      .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    if (reason !== null) {
      return refusal('unavailable', reason)
    }
    const { decisionId } = await ports.decisions.create({
      workspaceId,
      title: params.title,
      context: params.context,
      decision: params.decision,
      consequences: params.consequences
    })
    await engine.writer.revise(params.leadSessionId, closing.itemId, {
      ...round,
      decision: { state: 'saved', decisionId, reason: null }
    })
    return { ok: true, decisionId }
  }

  return service
}
