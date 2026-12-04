// The consults in flight on this host, keyed by `consultId`: the peer turns each one runs, the
// cards they write in the lead's chat, and what the lead is handed once they settle.

import type {
  AgentJournalMessageItem,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { switchItemAgentLabel } from '../../../shared/agent-session-switch-item'
import { consultLeadLabel } from '../../../shared/consult/consult-lead-label'
import {
  CONSULT_PEER_TURN_TIMEOUT_MS,
  resolveConsultBudgetPerMessage
} from '../../../shared/consult/consult-limits'
import type { ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import { runKeyedSerializedOperation } from '../../cli/keyed-promise-queue'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/structured-pointer-operation-id'
import {
  handoffTranscriptPath,
  writeHandoffTranscript
} from '../harness-switch/handoff-transcript-file'
import {
  askToExceedBudget,
  ConsultBudget,
  newestOwnerMessageId,
  type ConsultBudgetCharge
} from './consult-budget'
import { buildOwnerConsultContext, leadMessageSource } from './consult-context-builder'
import type { ConsultHostPorts } from './consult-host-ports'
import { ConsultJournalWriter } from './consult-journal-writer'
import {
  dropOwnerConsultDelivery,
  queueLeadNote,
  queueOwnerConsultDelivery
} from './consult-lead-delivery'
import { ConsultLeadQueue } from './consult-lead-queue'
import {
  consultCallerKey,
  isConsultForgettable,
  notifyConsultChanged,
  refusal,
  type Consult,
  type ConsultPeerCard,
  type PeerRun,
  type Refusal
} from './consult-model'
import { resolveConsultPeer, savedPeersFrom } from './consult-peer-roster'
import type { ConsultCaller } from './consult-service-contract'
import { repliesText } from './consult-wait-envelope'
import { PeerSessionRegistry } from './peer-session-registry'
import { runPeerTurn, type PeerTurnResult } from './peer-turn-runner'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class ConsultEngine {
  readonly consults = new Map<string, Consult>()
  readonly writer: ConsultJournalWriter
  readonly registry: PeerSessionRegistry
  readonly budget: ConsultBudget
  readonly leadQueue: ConsultLeadQueue
  private readonly byOperation = new Map<string, string>()
  private readonly peerTurns = new Map<string, Promise<void>>()

  constructor(readonly ports: ConsultHostPorts) {
    this.writer = new ConsultJournalWriter({ journal: ports.journal, fence: ports.fence })
    this.registry = new PeerSessionRegistry({
      store: ports.store,
      create: ports.createPeer,
      closeChild: ports.closePeerChild,
      now: ports.now
    })
    this.budget = new ConsultBudget(() =>
      resolveConsultBudgetPerMessage(ports.settings().consultBudgetPerMessage)
    )
    this.leadQueue = new ConsultLeadQueue(ports.isWorking, ports.turns)
  }

  /** Refuses a peer, and an agent acting for a chat other than its own. */
  callerRefusal(caller: ConsultCaller, leadSessionId: string): Refusal | null {
    if (caller.kind === 'agent') {
      if (this.ports.store.getRecord(caller.sessionId)?.peerOf) {
        return refusal('caller-is-peer', "Peers can't start consults.")
      }
      if (caller.sessionId !== leadSessionId) {
        return refusal('conflict', 'Only the chat itself can consult for it.')
      }
    }
    const lead = this.ports.store.getRecord(leadSessionId)
    if (!lead) {
      return refusal('not-found', 'No such chat.')
    }
    return lead.peerOf ? refusal('caller-is-peer', "Peers can't start consults.") : null
  }

  resolvePeers(
    refs: readonly Parameters<typeof resolveConsultPeer>[0][]
  ): { ok: true; peers: ResolvedPeer[] } | Refusal {
    const saved = savedPeersFrom(this.ports.settings())
    const peers = new Map<string, ResolvedPeer>()
    for (const ref of refs) {
      const resolved = resolveConsultPeer(ref, saved, this.ports.availability)
      if (!resolved.ok) {
        return refusal(resolved.reason, resolved.detail)
      }
      peers.set(resolved.peer.key, resolved.peer)
    }
    return { ok: true, peers: [...peers.values()] }
  }

  /** The consult a repeated operation already started, so a retried call never starts twice. */
  replayed(leadSessionId: string, operationId: string): string | undefined {
    return this.byOperation.get(`${leadSessionId}\u0000${operationId}`)
  }

  begin(input: {
    leadSessionId: string
    operationId: string
    askedBy: Consult['askedBy']
    brief: string
    peers: readonly ResolvedPeer[]
    fresh: boolean
    effort: string | null
    turnScope: AgentJournalTurnScope
    owner?: Consult['owner']
  }): Consult {
    const runs = input.peers.map((peer): [string, PeerRun] => [
      peer.key,
      {
        peer,
        sessionId: null,
        card: null,
        stop: null,
        charge: null,
        fresh: input.fresh,
        stopRequested: false
      }
    ])
    const consult: Consult = {
      consultId: this.ports.randomId(),
      leadSessionId: input.leadSessionId,
      askedBy: input.askedBy,
      brief: input.brief,
      effort: input.effort,
      turnScope: input.turnScope,
      status: 'running',
      runs: new Map(runs),
      reported: false,
      owner: input.owner ?? null,
      startedAt: this.ports.now(),
      settledAt: null,
      handedAt: null,
      changed: new Set()
    }
    this.sweep()
    this.consults.set(consult.consultId, consult)
    this.byOperation.set(`${input.leadSessionId}\u0000${input.operationId}`, consult.consultId)
    this.ports.logger.warn('consult started', {
      scope: 'consult',
      consultId: consult.consultId,
      sessionId: consult.leadSessionId,
      askedBy: consult.askedBy,
      peerKeys: input.peers.map((peer) => peer.key)
    })
    return consult
  }

  /** A lead consult: charged against the budget, or asked about when past it. Never waits. */
  async startLeadConsult(consult: Consult): Promise<void> {
    const journal = await this.ports.journal(consult.leadSessionId)
    const ownerMessageId = newestOwnerMessageId(journal.snapshot().items)
    const peers = consult.runs.size
    const charges = this.budget.tryCharge(consult.leadSessionId, ownerMessageId, peers)
    if (charges) {
      this.launch(consult, charges)
      return
    }
    consult.status = 'asking'
    void askToExceedBudget({
      journal,
      fence: () => this.ports.fence(consult.leadSessionId),
      turnScope: consult.turnScope,
      leadSessionId: consult.leadSessionId,
      consultId: consult.consultId,
      leadLabel: this.leadLabel(consult.leadSessionId),
      peerNames: [...consult.runs.values()].map((run) => run.peer.name),
      brief: consult.brief,
      now: this.ports.now,
      watch: this.ports.turns
    })
      .catch((error: unknown) => {
        this.warn('the consult budget question failed', consult, error)
        return 'continue-without' as const
      })
      .then((answer) => {
        if (answer === 'allow') {
          this.launch(
            consult,
            this.budget.forceCharge(consult.leadSessionId, ownerMessageId, peers)
          )
          return
        }
        consult.status = 'declined'
        consult.settledAt = this.ports.now()
        this.log(consult, null, 'declined', 0)
        notifyConsultChanged(consult)
      })
  }

  launch(consult: Consult, charges: readonly ConsultBudgetCharge[]): void {
    consult.status = 'running'
    consult.settledAt = null
    let index = 0
    for (const run of consult.runs.values()) {
      run.charge = charges[index] ?? null
      index += 1
      void this.runPeer(consult, run)
    }
    notifyConsultChanged(consult)
  }

  /** One peer's turn for this consult, from its session to its final card. */
  async runPeer(consult: Consult, run: PeerRun): Promise<void> {
    const startedAt = this.ports.now()
    if (run.stopRequested) {
      run.stopRequested = false
      await this.finishRun(consult, run, startedAt, {
        state: 'failed',
        reply: null,
        usage: null,
        failure: { reason: 'stopped', detail: 'Stopped.', resetsAt: null }
      })
      return
    }
    const stop = new AbortController()
    run.stop = stop
    const acquired = await this.registry
      .acquire(consult.leadSessionId, run.peer, { fresh: run.fresh, effort: consult.effort })
      .catch((error: unknown) => ({ ok: false as const, detail: errorText(error) }))
    run.fresh = false
    if (!acquired.ok) {
      await this.finishRun(consult, run, startedAt, {
        state: 'failed',
        reply: null,
        usage: null,
        failure: { reason: 'unavailable', detail: acquired.detail, resetsAt: null }
      })
      return
    }
    const { session } = acquired
    run.sessionId = session.sessionId
    run.card = {
      ...this.cardFor(consult, run, startedAt),
      peerSessionId: session.sessionId,
      peer: session.peerOf.peer,
      modelChangedFrom: session.modelChangedFrom ?? run.card?.modelChangedFrom ?? null
    }
    await this.writeCard(consult, run)
    const result = await runKeyedSerializedOperation(
      this.peerTurns,
      session.sessionId,
      async () => {
        const brief = await this.briefFor(consult, session.sessionId, session.peerOf.peer)
        const turn = await runPeerTurn({
          host: this.ports.turns,
          sessionId: session.sessionId,
          callerKey: consultCallerKey(consult.leadSessionId),
          body: brief.body,
          operationId: mintAgentSessionOperationId(this.ports.now()),
          timeoutMs: CONSULT_PEER_TURN_TIMEOUT_MS,
          stop: stop.signal,
          onActivity: (activity) => {
            if (run.card?.state === 'running') {
              run.card = { ...run.card, activity }
              void this.writeCard(consult, run).catch(() => undefined)
            }
          }
        })
        // a failed brief may never have reached the peer, so its next catch-up starts where this one did
        if (turn.state !== 'failed' && brief.lastContextItemId !== undefined) {
          await this.registry.setLastContextItemId(session.sessionId, brief.lastContextItemId)
        }
        return turn
      }
    ).catch((error: unknown): PeerTurnResult => ({
      state: 'failed',
      reply: null,
      usage: null,
      failure: { reason: 'crashed', detail: errorText(error), resetsAt: null }
    }))
    await this.finishRun(consult, run, startedAt, result)
  }

  private cardFor(consult: Consult, run: PeerRun, startedAt: number): ConsultPeerCard {
    return {
      kind: 'peer-card',
      consultId: consult.consultId,
      // A peer whose session was never made is still named by its key.
      peerSessionId: run.peer.key,
      peerKey: run.peer.key,
      peer: {
        name: run.peer.name,
        agent: run.peer.agent,
        model: run.peer.model,
        effort: consult.effort ?? run.peer.effort,
        color: run.peer.color,
        harnessVersion: null
      },
      askedBy: consult.askedBy,
      ...(consult.askedBy === 'lead'
        ? { askedByLabel: this.leadLabel(consult.leadSessionId) }
        : {}),
      brief: consult.brief,
      debate: consult.debate ?? null,
      state: 'running',
      activity: null,
      reply: null,
      failure: null,
      usage: null,
      modelChangedFrom: null,
      startedAt,
      finishedAt: null
    }
  }

  private async finishRun(
    consult: Consult,
    run: PeerRun,
    startedAt: number,
    result: PeerTurnResult
  ): Promise<void> {
    run.stop = null
    const finishedAt = this.ports.now()
    const card = run.card ?? this.cardFor(consult, run, startedAt)
    run.card = {
      ...card,
      peer: this.ranPeer(card.peer, run.sessionId),
      state: result.state,
      activity: null,
      reply: result.reply,
      failure: result.state === 'replied' ? null : result.failure,
      usage: result.usage,
      finishedAt
    }
    if (result.state === 'failed' && run.charge) {
      this.budget.refund(run.charge)
      run.charge = null
    }
    await this.writeCard(consult, run).catch((error: unknown) =>
      this.warn('a peer card could not be written', consult, error)
    )
    this.log(consult, run.peer.key, result.state, finishedAt - startedAt)
    if ([...consult.runs.values()].every((each) => each.stop === null && each.card !== null)) {
      consult.status = 'done'
      consult.settledAt = finishedAt
      await this.afterSettled(consult)
    }
    notifyConsultChanged(consult)
  }

  /** The lead's short model name, read when a card or question is written. */
  private leadLabel(leadSessionId: string): string {
    const lead = this.ports.store.getRecord(leadSessionId)
    return lead ? consultLeadLabel(lead.provider, lead.options?.model) : 'The agent'
  }

  /** The card's peer with the effort its session ran at, where it named none of its own. */
  private ranPeer(
    peer: ConsultPeerCard['peer'],
    sessionId: string | null
  ): ConsultPeerCard['peer'] {
    const ranEffort =
      sessionId === null ? undefined : this.ports.store.getRecord(sessionId)?.options?.effort
    return peer.effort === null && ranEffort ? { ...peer, effort: ranEffort } : peer
  }

  /** What the lead is owed once every peer settled. */
  private async afterSettled(consult: Consult): Promise<void> {
    if (consult.owner && !consult.owner.delivered) {
      if (this.allReplied(consult)) {
        await this.deliverOwnerConsult(consult)
      }
      return
    }
    if (consult.reported) {
      // A Retry after the lead was handed the replies: its reply rides the lead's next send.
      queueLeadNote(
        consult.leadSessionId,
        `consult:${consult.consultId}`,
        repliesText(consult, this.ports.now)
      )
    }
  }

  /** Stops a peer now, or before it starts when its turn has not begun. */
  stopRun(run: PeerRun): void {
    if (run.stop) {
      run.stop.abort()
    } else if (run.card === null) {
      run.stopRequested = true
    }
  }

  /** Forgets consults the lead was handed and no late wait or Retry needs any more. An `@@` consult
   *  still waiting on Retry or Continue to lead is never handed over, so it stays. */
  sweep(): void {
    const now = this.ports.now()
    for (const consult of this.consults.values()) {
      if (isConsultForgettable(consult, now)) {
        this.forget(consult.consultId)
      }
    }
  }

  /** Forgets every consult of a lead, as when its chat closes. */
  forgetLead(leadSessionId: string): void {
    for (const consult of this.consults.values()) {
      if (consult.leadSessionId === leadSessionId) {
        this.forget(consult.consultId)
      }
    }
    this.budget.forget(leadSessionId)
  }

  private forget(consultId: string): void {
    this.consults.delete(consultId)
    for (const [operation, id] of this.byOperation) {
      if (id === consultId) {
        this.byOperation.delete(operation)
      }
    }
  }

  allReplied(consult: Consult): boolean {
    return [...consult.runs.values()].every((run) => run.card?.state === 'replied')
  }

  /** The lead turn an owner's `@@` message becomes: the owner's words in the chat, the replies
   *  ahead of them for the lead. */
  async deliverOwnerConsult(consult: Consult): Promise<void> {
    const owner = consult.owner
    if (!owner || owner.delivered) {
      return
    }
    owner.delivered = true
    consult.reported = true
    consult.handedAt = this.ports.now()
    queueOwnerConsultDelivery(consult.leadSessionId, {
      consultId: consult.consultId,
      ownerText: owner.text,
      replies: repliesText(consult, this.ports.now)
    })
    const sent = await this.ports.turns
      .sendTurn({
        sessionId: consult.leadSessionId,
        callerKey: consultCallerKey(consult.leadSessionId),
        turn: {
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: owner.text }, ...owner.images]
          },
          delivery: 'queue',
          operationId: mintAgentSessionOperationId(this.ports.now()),
          expectedRuntimeFence: this.ports.fence(consult.leadSessionId)
        }
      })
      .catch((error: unknown) => ({
        kind: 'refused' as const,
        refusal: { message: errorText(error) }
      }))
    if (sent.kind === 'refused') {
      owner.delivered = false
      consult.reported = false
      dropOwnerConsultDelivery(consult.leadSessionId, consult.consultId)
      this.warn('an owner consult could not reach the lead', consult, sent.refusal.message)
    }
  }

  /** What one peer is sent for this consult. An owner consult carries the chat or its catch-up. */
  private async briefFor(
    consult: Consult,
    peerSessionId: string,
    peer: { agent: ResolvedPeer['agent']; model: string }
  ): Promise<{ body: AgentJournalMessageItem; lastContextItemId?: string | null }> {
    const lead = this.ports.store.getRecord(consult.leadSessionId)
    const from = leadMessageSource(
      consult.leadSessionId,
      lead?.conversationName ?? (lead ? switchItemAgentLabel(lead.provider) : null)
    )
    const message = (text: string): AgentJournalMessageItem => ({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }],
      ...(from ? { from } : {})
    })
    if (!consult.owner) {
      return { body: message(consult.brief) }
    }
    const journal = await this.ports.journal(consult.leadSessionId)
    const target = {
      stateDirectory: this.ports.stateDirectory(),
      sessionId: peerSessionId,
      switchItemId: `consult-${consult.consultId}`
    }
    const context = buildOwnerConsultContext({
      items: journal.snapshot().items,
      ownerText: consult.owner.text,
      peer,
      sinceItemId: this.ports.store.getRecord(peerSessionId)?.peerOf?.lastContextItemId ?? null,
      transcriptPath: handoffTranscriptPath(target)
    })
    if (context.fullTranscript !== null) {
      await writeHandoffTranscript({ ...target, text: context.fullTranscript }).catch(() => null)
    }
    return { body: message(context.text), lastContextItemId: context.lastContextItemId }
  }

  async writeCard(consult: Consult, run: PeerRun): Promise<void> {
    if (run.card) {
      await this.writer.writePeerCard(consult.leadSessionId, run.card, consult.turnScope)
    }
  }

  log(consult: Consult, peerKey: string | null, outcome: string, durationMs: number): void {
    this.ports.logger.warn('consult peer settled', {
      scope: 'consult',
      consultId: consult.consultId,
      sessionId: consult.leadSessionId,
      peerKey,
      outcome,
      durationMs
    })
  }

  warn(message: string, consult: Consult, error: unknown): void {
    this.ports.logger.warn(message, {
      scope: 'consult',
      consultId: consult.consultId,
      sessionId: consult.leadSessionId,
      error
    })
  }
}
