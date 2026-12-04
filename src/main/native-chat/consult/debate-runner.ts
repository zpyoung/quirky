// A debate between a lead chat and one peer: alternating turns for a bounded number of rounds,
// then the lead's closing summary and the peer's fixed-format check. The lead record's `debate`
// is the authoritative state; the debate-round items mirror it in the lead's chat.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import { readAgentMessageSource } from '../../../shared/agent-session-message-source'
import { switchItemAgentLabel } from '../../../shared/agent-session-switch-item'
import { parseDebateCheckReply } from '../../../shared/consult/consult-debate-check-reply'
import type { AgentSessionDebate, DebatePhase } from '../../../shared/consult/consult-debate-state'
import {
  peerCardIdentity,
  type AgentJournalDebateRoundItem,
  type DebateRoundState
} from '../../../shared/consult/consult-journal-items'
import type { ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/structured-pointer-operation-id'
import { leadMessageSource } from './consult-context-builder'
import { dropOwnerConsultDelivery, queueLeadContextForWords } from './consult-lead-delivery'
import { consultCallerKey, type Consult, type PeerRun } from './consult-model'
import type { ConsultEngine } from './consult-runs'
import { runPeerTurn } from './peer-turn-runner'

type DebateTurn = { reply: string; itemId: string | null }

type ActiveDebate = {
  debateId: string
  leadSessionId: string
  peer: ResolvedPeer
  topic: string
  startedAt: number
  round: number
  rounds: number
  phase: DebatePhase
  wrapUp: boolean
  stopped: boolean
  leadTurn: string | null
  peerTurn: string | null
  /** Lead journal items the peer has already been shown: other peers' cards and owner messages. */
  shownToPeer: Set<string>
  /** Owner messages the lead has already been shown; an interjection never reaches its agent. */
  shownToLead: Set<string>
  leadStop: AbortController | null
  peerConsult: Consult | null
  wakers: Set<() => void>
  done: Promise<void>
}

export type DebateStartInput = {
  leadSessionId: string
  peer: ResolvedPeer
  topic: string
  rounds: number
}

export type DebateControlAction = 'wrap-up' | 'stop' | 'add-round'

const LEAD_TURN_DETAIL = 'no file edits while the debate runs'

function wake(debate: ActiveDebate): void {
  debate.wakers.forEach((waker) => waker())
}

function isOwnerMessage(item: AgentJournalRenderItem): boolean {
  return (
    isRootAgentJournalItem(item) &&
    item.body.kind === 'message' &&
    item.body.role === 'user' &&
    readAgentMessageSource(item.body.from) === undefined
  )
}

function ownerSection(owner: readonly string[]): string[] {
  return owner.length > 0 ? [`The owner added:\n${owner.join('\n\n')}`] : []
}

function textOf(body: AgentJournalMessageItem): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/** Drives every running debate on this host, one per lead chat. */
export class DebateRunner {
  private readonly active = new Map<string, ActiveDebate>()

  constructor(private readonly engine: ConsultEngine) {}

  /** The debate this process drives for the lead, if any. */
  running(leadSessionId: string): { debateId: string } | null {
    const debate = this.active.get(leadSessionId)
    return debate ? { debateId: debate.debateId } : null
  }

  /** Starts a debate and returns at once; the lead's first turn queues behind its active one. */
  async start(input: DebateStartInput): Promise<string> {
    const { ports } = this.engine
    const debate: ActiveDebate = {
      debateId: ports.randomId(),
      leadSessionId: input.leadSessionId,
      peer: input.peer,
      topic: input.topic,
      startedAt: ports.now(),
      round: 1,
      rounds: input.rounds,
      phase: 'lead-turn',
      wrapUp: false,
      stopped: false,
      leadTurn: null,
      peerTurn: null,
      shownToPeer: new Set(),
      shownToLead: new Set(),
      leadStop: null,
      peerConsult: null,
      wakers: new Set(),
      done: Promise.resolve()
    }
    // claimed before any await, so a second start in the same chat sees this one
    this.active.set(input.leadSessionId, debate)
    try {
      const journal = await this.engine.writer.journal(input.leadSessionId)
      for (const item of journal.snapshot().items) {
        debate.shownToPeer.add(item.itemId)
        debate.shownToLead.add(item.itemId)
      }
      await this.persist(debate)
    } catch (error) {
      this.active.delete(input.leadSessionId)
      throw error
    }
    debate.done = this.drive(debate)
    return debate.debateId
  }

  async control(leadSessionId: string, action: DebateControlAction): Promise<boolean> {
    const debate = this.active.get(leadSessionId)
    if (!debate || debate.stopped) {
      return false
    }
    switch (action) {
      case 'stop':
        await this.stop(leadSessionId)
        return true
      case 'wrap-up':
        if (debate.phase === 'summary' || debate.phase === 'check') {
          return true
        }
        debate.wrapUp = true
        await this.persist(debate)
        await this.writeRound(debate, 'wrapping-up')
        return true
      case 'add-round':
        if (debate.phase === 'summary' || debate.phase === 'check' || debate.wrapUp) {
          return false
        }
        debate.rounds += 1
        await this.persist(debate)
        await this.writeRound(debate, debate.phase === 'paused' ? 'paused' : 'running')
        return true
    }
  }

  /** Cancels the active turn now and ends the debate with no summary, once the turn settled. */
  async stop(leadSessionId: string): Promise<void> {
    const debate = this.active.get(leadSessionId)
    if (!debate) {
      return
    }
    debate.stopped = true
    debate.leadStop?.abort()
    debate.peerConsult?.runs.forEach((run) => this.engine.stopRun(run))
    wake(debate)
    await debate.done
  }

  private async drive(debate: ActiveDebate): Promise<void> {
    try {
      await this.writeRound(debate, 'running')
      for (;;) {
        const lead = await this.leadTurn(
          debate,
          'lead-turn',
          this.roundInstruction(debate, await this.ownerInterjections(debate, debate.shownToLead))
        )
        if (!lead) {
          return await this.end(debate)
        }
        debate.leadTurn = lead.reply
        if (debate.wrapUp) {
          break
        }
        const peer = await this.peerTurn(debate, false, await this.peerBrief(debate))
        if (!peer) {
          return await this.end(debate)
        }
        debate.peerTurn = peer.reply
        if (debate.wrapUp || debate.round >= debate.rounds) {
          break
        }
        await this.writeRound(debate, 'finished')
        debate.round += 1
        await this.writeRound(debate, 'running')
      }
      const summary = await this.leadTurn(
        debate,
        'summary',
        this.summaryInstruction(debate, await this.ownerInterjections(debate, debate.shownToLead))
      )
      if (!summary) {
        return await this.end(debate)
      }
      const check = await this.peerTurn(debate, true, this.checkBrief(debate, summary.reply))
      if (!check) {
        return await this.end(debate)
      }
      await this.recordCheck(debate, check)
      await this.finish(debate, summary.itemId)
    } catch (error) {
      this.engine.ports.logger.warn('a debate failed', {
        scope: 'consult',
        sessionId: debate.leadSessionId,
        debateId: debate.debateId,
        error
      })
      debate.stopped = true
      await this.end(debate).catch(() => undefined)
    }
  }

  /** One lead turn; a failed or cancelled one ends the debate, as it has no Retry. Null then. */
  private async leadTurn(
    debate: ActiveDebate,
    phase: 'lead-turn' | 'summary',
    instruction: string
  ): Promise<DebateTurn | null> {
    if (debate.stopped) {
      return null
    }
    debate.phase = phase
    await this.persist(debate)
    const { ports } = this.engine
    const { leadSessionId } = debate
    const words =
      phase === 'summary'
        ? `Debate with ${debate.peer.name}: write the closing summary.`
        : `Debate with ${debate.peer.name} · round ${debate.round} of ${debate.rounds}: your turn.`
    const deliveryId = `debate:${debate.debateId}:${ports.randomId()}`
    queueLeadContextForWords(leadSessionId, { id: deliveryId, words, context: instruction })
    // a source keeps the runner's own sends from counting as owner messages
    const senderName = `${debate.peer.name} (debate)`
    const peerSessionId = this.engine.registry.findLive(leadSessionId, debate.peer.key)?.sessionId
    const from =
      (peerSessionId ? leadMessageSource(peerSessionId, senderName) : null) ??
      leadMessageSource(leadSessionId, senderName)
    debate.leadStop = new AbortController()
    try {
      const result = await runPeerTurn({
        host: ports.turns,
        sessionId: leadSessionId,
        callerKey: consultCallerKey(leadSessionId),
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: words }],
          ...(from ? { from } : {})
        },
        operationId: mintAgentSessionOperationId(ports.now()),
        delivery: 'queue',
        stop: debate.leadStop.signal
      })
      if (debate.stopped) {
        return null
      }
      if (result.state === 'replied') {
        return { reply: result.reply, itemId: await this.newestLeadReplyItemId(leadSessionId) }
      }
    } finally {
      debate.leadStop = null
      dropOwnerConsultDelivery(leadSessionId, deliveryId)
    }
    debate.stopped = true
    return null
  }

  /** One peer turn as a consult of its own, so its card offers Retry. A failed turn pauses the
   *  debate until a Retry replies or the debate is stopped. Null once stopped. */
  private async peerTurn(
    debate: ActiveDebate,
    check: boolean,
    brief: string
  ): Promise<DebateTurn | null> {
    if (debate.stopped) {
      return null
    }
    debate.phase = check ? 'check' : 'peer-turn'
    await this.persist(debate)
    const consult = this.engine.begin({
      leadSessionId: debate.leadSessionId,
      operationId: `debate:${debate.debateId}:${this.engine.ports.randomId()}`,
      askedBy: 'lead',
      brief,
      peers: [debate.peer],
      fresh: false,
      effort: null,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
    consult.debate = { debateId: debate.debateId, round: debate.round, check }
    debate.peerConsult = consult
    const run = consult.runs.get(debate.peer.key)
    if (!run) {
      return null
    }
    const settled = (): boolean =>
      consult.status === 'done' && run.stop === null && run.card?.state !== 'running'
    this.engine.launch(consult, [])
    let paused = false
    let failedCard: PeerRun['card'] = null
    for (;;) {
      // a Retry writes a new card, so a settled card other than the failed one is its outcome
      await this.until(debate, () => settled() && run.card !== failedCard, consult)
      if (debate.stopped) {
        return null
      }
      if (run.card?.state === 'replied') {
        break
      }
      failedCard = run.card
      if (!paused) {
        paused = true
        await this.pause(debate)
      }
    }
    debate.peerConsult = null
    consult.reported = true
    consult.handedAt = this.engine.ports.now()
    if (paused) {
      debate.phase = check ? 'check' : 'peer-turn'
      await this.persist(debate)
      await this.writeRound(debate, debate.wrapUp ? 'wrapping-up' : 'running')
    }
    return {
      reply: run.card?.reply ?? '',
      itemId: agentJournalItemKey(peerCardIdentity(consult.consultId, debate.peer.key))
    }
  }

  private async pause(debate: ActiveDebate): Promise<void> {
    debate.phase = 'paused'
    await this.persist(debate)
    await this.writeRound(debate, 'paused')
  }

  /** Resolves once `ready` holds or the debate is stopped, checking at every consult change. */
  private until(debate: ActiveDebate, ready: () => boolean, consult?: Consult): Promise<void> {
    return new Promise((resolve) => {
      const check = (): void => {
        if (debate.stopped || ready()) {
          debate.wakers.delete(check)
          consult?.changed.delete(check)
          resolve()
        }
      }
      debate.wakers.add(check)
      consult?.changed.add(check)
      check()
    })
  }

  private roundInstruction(debate: ActiveDebate, owner: string[]): string {
    const opening =
      debate.peerTurn === null
        ? 'Open the debate with your position.'
        : `${debate.peer.name}'s latest turn:\n${debate.peerTurn}`
    return [
      `You are debating ${debate.peer.name} on: ${debate.topic}`,
      `This is round ${debate.round} of ${debate.rounds}. ${opening}`,
      ...ownerSection(owner),
      `Answer ${debate.peer.name} directly and cite evidence over agreement. Make ${LEAD_TURN_DETAIL}.`
    ].join('\n\n')
  }

  private summaryInstruction(debate: ActiveDebate, owner: string[]): string {
    return [
      `The debate with ${debate.peer.name} on "${debate.topic}" is over.`,
      ...(debate.peerTurn !== null && debate.leadTurn !== null
        ? [`${debate.peer.name}'s last turn:\n${debate.peerTurn}`]
        : []),
      ...ownerSection(owner),
      'Write a closing summary of what you agreed on and what is still open.',
      `Record each point still open with \`quirky consult open-point ${debate.peer.name} "<point>"\`. Make ${LEAD_TURN_DETAIL}.`
    ].join('\n\n')
  }

  /** The lead's latest turn, then what the peer hasn't seen since its last turn: replies from
   *  other peers the lead consulted, and the owner's interjections. */
  private async peerBrief(debate: ActiveDebate): Promise<string> {
    const journal = await this.engine.writer.journal(debate.leadSessionId)
    const lead = this.engine.ports.store.getRecord(debate.leadSessionId)
    const leadLabel = lead ? switchItemAgentLabel(lead.provider) : 'The lead'
    const thirdPeers: string[] = []
    const owner: string[] = []
    for (const item of journal.snapshot().items) {
      if (debate.shownToPeer.has(item.itemId)) {
        continue
      }
      const { body } = item
      if (body.kind === 'peer-card') {
        if (body.state === 'running' || body.debate?.debateId === debate.debateId) {
          continue
        }
        if (body.reply !== null) {
          thirdPeers.push(`${body.peer.name} replied: ${body.reply}`)
        }
        debate.shownToPeer.add(item.itemId)
      } else if (body.kind === 'message' && isOwnerMessage(item)) {
        owner.push(textOf(body))
        debate.shownToPeer.add(item.itemId)
      }
    }
    return [
      `You are debating ${leadLabel} on: ${debate.topic}`,
      `Round ${debate.round} of ${debate.rounds}. ${leadLabel}'s latest turn:\n${debate.leadTurn ?? ''}`,
      ...(thirdPeers.length > 0
        ? [`Other peers ${leadLabel} consulted since your last turn:\n${thirdPeers.join('\n\n')}`]
        : []),
      ...ownerSection(owner),
      'Reply with your position and cite evidence. Make no file edits.'
    ].join('\n\n')
  }

  /** The owner's messages in the lead chat that `shown` does not hold yet, marking them shown. */
  private async ownerInterjections(debate: ActiveDebate, shown: Set<string>): Promise<string[]> {
    const journal = await this.engine.writer.journal(debate.leadSessionId)
    const owner: string[] = []
    for (const item of journal.snapshot().items) {
      if (!shown.has(item.itemId) && item.body.kind === 'message' && isOwnerMessage(item)) {
        owner.push(textOf(item.body))
        shown.add(item.itemId)
      }
    }
    return owner
  }

  private checkBrief(debate: ActiveDebate, summary: string): string {
    return [
      `The debate on "${debate.topic}" is over. This is the closing summary:`,
      summary,
      'Check that it represents your positions fairly. Answer in exactly one of two forms and nothing else:',
      'CONFIRM',
      'or one line for each point the summary misrepresents:',
      'DISPUTE: <the point as you see it>'
    ].join('\n\n')
  }

  /** Each dispute line becomes an Open marker; a reply in neither form creates none. */
  private async recordCheck(debate: ActiveDebate, check: DebateTurn): Promise<void> {
    const parsed = parseDebateCheckReply(check.reply)
    if (parsed.kind !== 'disputes') {
      return
    }
    for (const point of parsed.points) {
      await this.engine.writer.writeOpenPoint(debate.leadSessionId, {
        kind: 'open-point',
        openPointId: this.engine.ports.randomId(),
        peerName: debate.peer.name,
        text: point,
        source: 'debate-check',
        sourceItemId: check.itemId,
        state: 'open',
        resolvedAt: null,
        deliveredToLead: false
      })
    }
  }

  private async finish(debate: ActiveDebate, summaryItemId: string | null): Promise<void> {
    const lead = this.engine.ports.store.getRecord(debate.leadSessionId)
    const reason = lead
      ? await this.engine.ports.decisions
          .unavailableReason(lead.location.workspaceId)
          .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
      : 'The chat no longer exists.'
    await this.writeRound(debate, 'finished', {
      summaryItemId,
      decision:
        reason === null
          ? { state: 'available', decisionId: null, reason: null }
          : { state: 'unavailable', decisionId: null, reason }
    })
    await this.clear(debate)
  }

  /** A stopped debate: its round reads stopped and the lead record forgets it. */
  private async end(debate: ActiveDebate): Promise<void> {
    await this.writeRound(debate, 'stopped')
    await this.clear(debate)
  }

  private async clear(debate: ActiveDebate): Promise<void> {
    if (this.active.get(debate.leadSessionId) === debate) {
      this.active.delete(debate.leadSessionId)
    }
    await this.engine.ports.store.updateDebate(debate.leadSessionId, undefined)
  }

  private persist(debate: ActiveDebate): Promise<void> {
    const state: AgentSessionDebate = {
      debateId: debate.debateId,
      peerKey: debate.peer.key,
      topic: debate.topic,
      round: debate.round,
      rounds: debate.rounds,
      phase: debate.phase,
      wrapUp: debate.wrapUp,
      startedAt: debate.startedAt
    }
    return this.engine.ports.store.updateDebate(debate.leadSessionId, state)
  }

  private async writeRound(
    debate: ActiveDebate,
    state: DebateRoundState,
    extra: Partial<Pick<AgentJournalDebateRoundItem, 'summaryItemId' | 'decision'>> = {}
  ): Promise<void> {
    await this.engine.writer.writeDebateRound(debate.leadSessionId, {
      kind: 'debate-round',
      debateId: debate.debateId,
      peerName: debate.peer.name,
      topic: debate.topic,
      round: debate.round,
      rounds: debate.rounds,
      state,
      summaryItemId: extra.summaryItemId ?? null,
      decision: extra.decision ?? { state: 'unavailable', decisionId: null, reason: null }
    })
  }

  private async newestLeadReplyItemId(leadSessionId: string): Promise<string | null> {
    const journal = await this.engine.writer.journal(leadSessionId)
    return (
      journal
        .snapshot()
        .items.findLast(
          (item) =>
            isRootAgentJournalItem(item) &&
            item.body.kind === 'message' &&
            item.body.role === 'assistant'
        )?.itemId ?? null
    )
  }
}
