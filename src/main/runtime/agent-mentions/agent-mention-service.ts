// The ping send path. A ping reaches its target as a real turn; a reply to a ping the person sent
// is shown in the chat it was sent from instead, so that chat's agent is never dispatched.

import { randomBytes } from 'node:crypto'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import {
  AGENT_MENTION_ERROR_CODES as CODES,
  isAgentMentionPingId,
  type AgentMentionDelivery,
  type AgentMentionListResult,
  type AgentMentionOrigin,
  type AgentMentionRenameResult,
  type AgentMentionSendResult,
  type AgentMentionTarget
} from '../../../shared/agent-mention-types'
import {
  incomingMentionItemIdentity,
  outgoingMentionItemIdentity,
  type AgentJournalMentionItem,
  type AgentMentionItemDelivery,
  type AgentMentionStructuredDelivery,
  type AgentMentionPeer
} from '../../../shared/agent-session-mention-item'
import type { AgentMessageSource } from '../../../shared/agent-session-message-source'
import { formatAgentMentionTurn } from '../../../shared/agent-mention-turn-text'
import {
  formatQuirkySessionAddress,
  isQuirkySessionId
} from '../../../shared/quirky-session-address'
import { AgentMentionError } from './agent-mention-error'
import type { AgentMentionDirectory } from './agent-mention-directory'
import {
  AgentMentionLoopGuard,
  type AgentMentionPartyKey,
  type AgentMentionPingRecord
} from './agent-mention-loop-guard'

export type AgentMentionSender =
  | { kind: 'user'; sessionId: string }
  | { kind: 'agent-session'; sessionId: string }
  | { kind: 'agent-terminal'; terminalHandle: string }

export type AgentMentionSendInput = {
  sender: AgentMentionSender
  to: string
  text: string
  replyTo?: string
  pingId?: string
}

export type AgentMentionRenameInput =
  | { sessionId: string; handle: string }
  | { terminalHandle: string; handle: string }

export type AgentMentionTurnDelivery = Exclude<AgentMentionDelivery, 'shown'>

type AgentMentionStructuredAnswer = {
  delivery: AgentMentionTurnDelivery
  reference?: AgentMentionStructuredDelivery
}

/** Progress of a ping the target has not yet acknowledged. */
export type AgentMentionHeldFate = AgentMentionItemDelivery

/** What the send path needs of the agent-session host and the terminal source. */
export type AgentMentionHostPort = {
  /**
   * Sends a turn into a structured chat; a held receipt can be observed after the item is written.
   */
  sendTurn(input: {
    sessionId: string
    body: AgentJournalMessageItem
    pingId: string
    callerKey: string
  }): Promise<AgentMentionStructuredAnswer>
  /** After a `pending` answer, `onSettled` is called at most once, when the held ping settles. */
  sendTerminal(input: {
    terminalHandle: string
    text: string
    pingId: string
    onSettled?: (fate: AgentMentionHeldFate) => void
  }): Promise<AgentMentionTurnDelivery>
  writeMention(sessionId: string, body: AgentJournalMentionItem): Promise<void>
  /** The outgoing `mention` item for `pingId` in any session of `rootSessionId`'s lineage. */
  findOutgoingMention(
    rootSessionId: string,
    pingId: string
  ): Promise<AgentJournalMentionItem | null>
}

export type AgentMentionServiceDeps = {
  directory: AgentMentionDirectory
  host: AgentMentionHostPort
  guard?: AgentMentionLoopGuard
  newPingId?: () => string
  /** The CLI command the pinged agent is told to reply with. */
  cliCommand?: () => string
}

export function newAgentMentionPingId(now = Date.now()): string {
  return `ping_${now}_${randomBytes(8).toString('hex')}`
}

export function agentMentionPartyKey(target: AgentMentionTarget): AgentMentionPartyKey {
  return target.sessionId ? `session:${target.sessionId}` : `terminal:${target.terminalHandle}`
}

function peerOf(target: AgentMentionTarget): AgentMentionPeer {
  return {
    handle: target.handle,
    sessionId: target.sessionId,
    terminalHandle: target.terminalHandle,
    agent: target.agent,
    name: target.name
  }
}

function senderSource(
  from: AgentMentionTarget,
  ping: { pingId: string; replyTo: string | null; hop: number; origin: AgentMentionOrigin }
): AgentMessageSource {
  const quirkySessionId =
    from.sessionId && isQuirkySessionId(from.sessionId) ? from.sessionId : null
  return {
    kind: 'agent',
    senders: [
      {
        party: {
          address: quirkySessionId
            ? formatQuirkySessionAddress(quirkySessionId)
            : (from.terminalHandle ?? from.handle),
          terminalHandle: from.terminalHandle,
          quirkySessionId
        },
        name: `@${from.handle}`
      }
    ],
    orchestration: {
      message: 'ping',
      ...ping,
      handle: from.handle,
      ...(from.liveSessionId && isQuirkySessionId(from.liveSessionId)
        ? { senderSessionId: from.liveSessionId }
        : {})
    }
  }
}

export class AgentMentionService {
  private readonly guard: AgentMentionLoopGuard
  private readonly newPingId: () => string

  constructor(private readonly deps: AgentMentionServiceDeps) {
    this.guard = deps.guard ?? new AgentMentionLoopGuard()
    this.newPingId = deps.newPingId ?? (() => newAgentMentionPingId())
  }

  get directory(): AgentMentionDirectory {
    return this.deps.directory
  }

  async list(filter: { workspaceId?: string }): Promise<AgentMentionListResult> {
    return { agents: await this.deps.directory.list(filter) }
  }

  async rename(input: AgentMentionRenameInput): Promise<AgentMentionRenameResult> {
    const renamed = await this.deps.directory.rename(input)
    if (!renamed.ok) {
      throw new AgentMentionError(renamed.code, renamed.message)
    }
    return { target: renamed.target }
  }

  async send(input: AgentMentionSendInput): Promise<AgentMentionSendResult> {
    const text = input.text.trim()
    if (!text) {
      throw new AgentMentionError(CODES.textEmpty, 'The ping is empty. Nothing was sent.')
    }
    const from = await this.resolveSender(input.sender)
    const resolved = await this.deps.directory.resolve(input.to)
    if (!resolved.ok) {
      throw new AgentMentionError(resolved.code, `${resolved.message} Nothing was sent.`)
    }
    const to = resolved.target
    const fromKey = agentMentionPartyKey(from)
    const toKey = agentMentionPartyKey(to)
    if (fromKey === toKey) {
      throw new AgentMentionError(CODES.self, `@${to.handle} is this agent. Nothing was sent.`)
    }
    const origin: AgentMentionOrigin = input.sender.kind === 'user' ? 'user' : 'agent'
    const answering = input.replyTo
      ? await this.findAnswered(input.replyTo, { from, fromKey, to, toKey })
      : null
    for (const party of [from, to]) {
      if (
        party.terminalHandle &&
        this.deps.directory.describeTerminal(party.terminalHandle)?.handle !== party.handle
      ) {
        throw new AgentMentionError(
          CODES.targetUnreachable,
          `@${party.handle} no longer names that terminal agent. Nothing was sent.`
        )
      }
    }
    const hop = this.guard.hopFor({ origin, from: fromKey, answering })
    const refusal = this.guard.refusal({ origin, from: fromKey, to: toKey, hop })
    if (refusal) {
      throw new AgentMentionError(
        refusal.kind === 'loop' ? CODES.loopGuard : CODES.rateLimited,
        refusal.message
      )
    }
    const pingId =
      input.pingId && isAgentMentionPingId(input.pingId) ? input.pingId : this.newPingId()
    const replyTo = answering?.pingId ?? null
    // a held ping can settle before the outgoing item is first written, or long after
    const held: {
      fate: AgentMentionHeldFate | null
      rewrite: ((fate: AgentMentionHeldFate) => void) | null
    } = { fate: null, rewrite: null }
    const onSettled = (fate: AgentMentionHeldFate): void => {
      held.fate = fate
      held.rewrite?.(fate)
    }
    const answer =
      answering?.origin === 'user'
        ? { delivery: await this.showReply({ to, from, pingId, replyTo, text, hop }) }
        : await this.deliverTurn({
            to,
            from,
            fromKey,
            pingId,
            replyTo,
            text,
            hop,
            origin,
            onSettled
          })
    const { delivery } = answer
    this.guard.recordDelivered({ pingId, from: fromKey, to: toKey, origin, hop })
    if (from.liveSessionId) {
      const senderSessionId = from.liveSessionId
      const outgoing: AgentJournalMentionItem = {
        kind: 'mention',
        direction: 'outgoing',
        pingId,
        ...(replyTo ? { replyTo } : {}),
        origin,
        peer: peerOf(to),
        text,
        hop,
        ...('reference' in answer && answer.reference
          ? { structuredDelivery: answer.reference }
          : {})
      }
      const write = (status: AgentMentionItemDelivery | null): Promise<void> =>
        this.deps.host
          .writeMention(senderSessionId, status ? { ...outgoing, delivery: status } : outgoing)
          .catch((error: unknown) => {
            console.warn('[agent-mention] outgoing item not written', pingId, error)
          })
      let written = write(held.fate ?? (delivery === 'shown' ? null : delivery))
      // chained, so a settled status never lands before the item it revises
      held.rewrite = (fate) => {
        written = written.then(() => write(fate))
      }
      await written
    }
    return { pingId, hop, origin, to, delivery }
  }

  private async resolveSender(sender: AgentMentionSender): Promise<AgentMentionTarget> {
    const target =
      sender.kind === 'agent-terminal'
        ? this.deps.directory.describeTerminal(sender.terminalHandle)
        : await this.deps.directory.describeSession(sender.sessionId)
    if (!target) {
      throw new AgentMentionError(
        CODES.senderUnknown,
        sender.kind === 'agent-terminal'
          ? `Terminal ${sender.terminalHandle} is not a listed agent, so it cannot send pings. Nothing was sent.`
          : `No agent session ${sender.sessionId} exists on this host. Nothing was sent.`
      )
    }
    return target
  }

  /**
   * The ping a reply answers. It must have gone from the agent this reply goes to, to the agent
   * replying; anything else is someone else's ping.
   */
  private async findAnswered(
    pingId: string,
    parties: {
      from: AgentMentionTarget
      fromKey: AgentMentionPartyKey
      to: AgentMentionTarget
      toKey: AgentMentionPartyKey
    }
  ): Promise<AgentMentionPingRecord> {
    const remembered = this.guard.lookup(pingId)
    if (remembered && remembered.from === parties.toKey && remembered.to === parties.fromKey) {
      return remembered
    }
    const item =
      !remembered && parties.to.sessionId
        ? await this.deps.host.findOutgoingMention(parties.to.sessionId, pingId)
        : null
    if (
      item &&
      item.direction === 'outgoing' &&
      agentMentionPeerKey(item.peer) === parties.fromKey
    ) {
      return {
        pingId,
        from: parties.toKey,
        to: parties.fromKey,
        origin: item.origin,
        hop: item.hop
      }
    }
    throw new AgentMentionError(
      CODES.replyUnknown,
      `@${parties.to.handle} sent no ping ${pingId} to @${parties.from.handle}. Send without --reply-to to start a new ping. Nothing was sent.`
    )
  }

  private async deliverTurn(ping: {
    to: AgentMentionTarget
    from: AgentMentionTarget
    fromKey: AgentMentionPartyKey
    pingId: string
    replyTo: string | null
    text: string
    hop: number
    origin: AgentMentionOrigin
    onSettled: (fate: AgentMentionHeldFate) => void
  }): Promise<AgentMentionStructuredAnswer> {
    const turnText = formatAgentMentionTurn({
      cliCommand: this.deps.cliCommand?.() ?? 'quirky',
      sender: {
        handle: ping.from.handle,
        agent: ping.from.agent,
        name: ping.from.name,
        kind: ping.from.kind
      },
      origin: ping.origin,
      pingId: ping.pingId,
      replyTo: ping.replyTo,
      text: ping.text
    })
    if (ping.to.kind === 'terminal' && ping.to.terminalHandle) {
      return {
        delivery: await this.deps.host.sendTerminal({
          terminalHandle: ping.to.terminalHandle,
          text: turnText,
          pingId: ping.pingId,
          onSettled: ping.onSettled
        })
      }
    }
    if (!ping.to.liveSessionId) {
      throw new AgentMentionError(CODES.targetUnreachable, `@${ping.to.handle} cannot be reached.`)
    }
    return this.deps.host.sendTurn({
      sessionId: ping.to.liveSessionId,
      pingId: ping.pingId,
      callerKey: `trusted-local:agent-mention:${ping.fromKey}`,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: turnText }],
        from: senderSource(ping.from, {
          pingId: ping.pingId,
          replyTo: ping.replyTo,
          hop: ping.hop,
          origin: ping.origin
        })
      }
    })
  }

  private async showReply(reply: {
    to: AgentMentionTarget
    from: AgentMentionTarget
    pingId: string
    replyTo: string | null
    text: string
    hop: number
  }): Promise<'shown'> {
    if (!reply.to.liveSessionId) {
      throw new AgentMentionError(CODES.targetUnreachable, `@${reply.to.handle} cannot be reached.`)
    }
    await this.deps.host.writeMention(reply.to.liveSessionId, {
      kind: 'mention',
      direction: 'incoming',
      pingId: reply.pingId,
      ...(reply.replyTo ? { replyTo: reply.replyTo } : {}),
      origin: 'agent',
      peer: peerOf(reply.from),
      text: reply.text,
      hop: reply.hop
    })
    return 'shown'
  }
}

function agentMentionPeerKey(peer: AgentMentionPeer): AgentMentionPartyKey {
  return peer.sessionId ? `session:${peer.sessionId}` : `terminal:${peer.terminalHandle}`
}

/** The item key the outgoing and incoming items of `pingId` are journaled under. */
export function agentMentionItemKeys(pingId: string): { outgoing: string; incoming: string } {
  return {
    outgoing: agentJournalItemKey(outgoingMentionItemIdentity(pingId)),
    incoming: agentJournalItemKey(incomingMentionItemIdentity(pingId))
  }
}
