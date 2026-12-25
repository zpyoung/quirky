import { randomUUID } from 'node:crypto'
import {
  AVATAR_UNSETTLEABLE_KINDS,
  type AvatarCoverableKind,
  type InboxItem
} from '../../shared/avatar/avatar-types'
import type { QuestionSource } from '../../shared/avatar/avatar-agent-contract'
import { questionAnswerRefusal, type AvatarRuleContext } from '../../shared/avatar/avatar-rules'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import {
  readHeimdallFence,
  readPendingRequests,
  respondToChatQuestion
} from './avatar-chat-requests'
import { chatWorktree } from './avatar-agent-location'
import {
  AvatarGateError,
  type AvatarHoldPort,
  type AvatarTurnContext
} from './avatar-gate-contract'
import { answerWaitingEscalation } from './avatar-escalation-answer'
import { AvatarItemActionError, runItemAction, type AvatarItemAnswer } from './avatar-item-actions'
import type { AvatarRpcPort } from './avatar-rpc-port'
import type { AvatarSettlement } from './avatar-settle'
import type { AvatarStores } from './avatar-stores'
import { resolveAvatarTarget } from './avatar-target-resolution'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import {
  addressedUserReply,
  type UserReplyAddress,
  type UserReplyRecipient
} from './avatar-user-request'
import { normalizedName } from './avatar-turn-scope'
import { AGENT_NAMES, titleHasAgentName } from '../../shared/agent-name-token-match'

export type AvatarQuestionDeps = {
  stores: Pick<AvatarStores, 'rules' | 'inbox' | 'log'>
  rpc: AvatarRpcPort
  settlement: Pick<AvatarSettlement, 'settle' | 'settleRefusalOnHost'>
  hold: AvatarHoldPort
}

export type AvatarQuestionAnswer = {
  source: QuestionSource
  answer: AvatarItemAnswer
  ruleId?: string
}

// a question source has no inbox kind of its own; these are the kinds a judgment rule names for it
/** The host resolves a gate only for the terminal that coordinates its Run, which the avatar is not. */
const GATE_NOT_ANSWERABLE =
  "An orchestration gate can only be resolved by the Run's coordinator; answer it from that coordinator's terminal."

const COVERED_KIND: Record<Exclude<QuestionSource['kind'], 'inbox-item'>, AvatarCoverableKind> = {
  'heimdall-question': 'heimdall-escalation',
  'heimdall-escalation': 'heimdall-escalation',
  'orchestration-gate': 'orchestration-gate',
  'agent-question': 'ask'
}

/** Whether the user's "For <name>," names this question's project in full, or by its last words. */
function inNamedProject(item: InboxItem, name: string): boolean {
  const wanted = normalizedName(name)
  const project = item.origin?.projectLabel
  const label = project ? normalizedName(project) : ''
  return wanted.length > 0 && (label === wanted || label.endsWith(` ${wanted}`))
}

// a readable session name says nothing of the agent's type, so only another agent's name rules Claude out
function mayBeClaude(label: string | null | undefined): boolean {
  return (
    !label ||
    titleHasAgentName(label, 'claude') ||
    !AGENT_NAMES.some((name) => titleHasAgentName(label, name))
  )
}

function isAddressed(item: InboxItem, recipient: UserReplyRecipient): boolean {
  const label = item.origin?.agentLabel
  if (recipient.kind !== 'named') {
    return recipient.kind === 'any' || mayBeClaude(label)
  }
  const key = parseHoldKey(item.holdKey)
  const id =
    key?.kind === 'chat-prompt'
      ? key.sessionId
      : key?.kind === 'heimdall'
        ? key.watcherId
        : item.origin?.paneKey
  const wanted = recipient.name.normalize('NFKC').toLowerCase()
  return [label, id].some((name) => name?.trim().normalize('NFKC').toLowerCase() === wanted)
}

/** Whether a waiting question can't be ruled out as the one the user's words address. */
function mayBeAddressed(item: InboxItem, address: UserReplyAddress): boolean {
  const label = item.origin?.agentLabel?.trim().normalize('NFKC').toLowerCase()
  const recipientFits =
    address.recipient.kind === 'claude'
      ? !AGENT_NAMES.some((name) => name !== 'claude' && name === label)
      : isAddressed(item, address.recipient)
  const projectFits =
    address.project === null || !item.origin?.projectLabel || inNamedProject(item, address.project)
  return recipientFits && projectFits
}

function answerText(answer: AvatarItemAnswer): string {
  return (answer.text ?? answer.optionId ?? '').trim()
}

/**
 * Answers the questions agents and watchers are waiting on, for the avatar. A rule that covers the
 * question lets it run; the gate holds every other answer for you before `answer` is called.
 */
export class AvatarQuestionAnswerer {
  private readonly usedReplies = new Set<string>()

  constructor(private readonly deps: AvatarQuestionDeps) {}

  /** Releases the one-use reply fence when its user turn ends. */
  endTurn(turnId: string): void {
    this.usedReplies.delete(turnId)
  }

  /** A typed reply selects one waiting question, never a guess among agents or a reusable yes. */
  claimUserReply(
    turn: AvatarTurnContext | null,
    source: QuestionSource,
    hostId: string,
    reply: string,
    dryRun: boolean
  ): boolean {
    const address = turn?.origin === 'user' ? addressedUserReply(turn, reply) : null
    if (turn === null || address === null || this.usedReplies.has(turn.turnId)) {
      return false
    }
    // any kind may be the question the user read, so every open item counts against the answer
    const open = this.deps.stores.inbox
      .listByState(['held', 'batched', 'direct', 'delivered-direct'])
      .filter((item) => !item.informational)
    const waiting = open.filter((item) =>
      ['ask', 'chat-prompt', 'heimdall-escalation'].includes(item.kind)
    )
    const matches = (item: InboxItem): boolean => {
      if (source.kind === 'inbox-item') {
        return item.id === source.itemId
      }
      if (item.hostId !== hostId) {
        return false
      }
      const key = parseHoldKey(item.holdKey)
      if (source.kind === 'agent-question') {
        return (
          key?.kind === 'chat-prompt' &&
          key.sessionId === source.sessionId &&
          key.promptId === source.requestId
        )
      }
      if (source.kind === 'heimdall-escalation') {
        return (
          key?.kind === 'heimdall' &&
          key.watcherId === source.watcherId &&
          key.entryId === source.escalationId
        )
      }
      if (source.kind === 'heimdall-question') {
        return (
          key?.kind === 'heimdall' &&
          key.watcherId === source.watcherId &&
          key.entryId === source.messageId
        )
      }
      return false
    }
    const selected = waiting.filter(matches)
    if (selected.length !== 1) {
      return false
    }
    const [chosen] = selected
    if (
      !isAddressed(chosen, address.recipient) ||
      (address.project !== null && !inNamedProject(chosen, address.project))
    ) {
      return false
    }
    if (open.filter((item) => mayBeAddressed(item, address)).length !== 1) {
      return false
    }
    if (!dryRun) {
      this.usedReplies.add(turn.turnId)
    }
    return true
  }

  /** The inbox item a source names, when it is one. */
  itemOf(source: QuestionSource): InboxItem | null {
    return source.kind === 'inbox-item' ? this.deps.stores.inbox.get(source.itemId) : null
  }

  /** Why the avatar must never answer this source, or null. Your own decisions stay yours. */
  unanswerable(source: QuestionSource, answer?: AvatarItemAnswer): string | null {
    if (
      answer?.answers !== undefined &&
      (source.kind !== 'inbox-item' || this.itemOf(source)?.kind !== 'ask')
    ) {
      return 'Per-question answers are only for CLI ask cards.'
    }
    if (source.kind === 'orchestration-gate') {
      return GATE_NOT_ANSWERABLE
    }
    if (source.kind !== 'inbox-item') {
      return null
    }
    const item = this.itemOf(source)
    if (item === null) {
      return `No item ${source.itemId}.`
    }
    return AVATAR_UNSETTLEABLE_KINDS.some((kind) => kind === item.kind)
      ? `${item.kind} items stay with you and the workstream's liaison.`
      : null
  }

  /** Why no rule covers this answer, or null when the cited rule does. */
  async ruleRefusal(call: AvatarQuestionAnswer, hostId: string): Promise<string | null> {
    if (call.ruleId === undefined) {
      return 'no-rule-cited'
    }
    const rule = this.deps.stores.rules.get(call.ruleId)
    if (rule === null) {
      return 'rule-not-found'
    }
    const { source } = call
    if (source.kind === 'inbox-item') {
      const item = this.itemOf(source)
      return item === null ? 'item-not-found' : this.deps.settlement.settleRefusalOnHost(rule, item)
    }
    let context: AvatarRuleContext
    try {
      context = await this.contextOf(source, hostId)
    } catch {
      return 'rule-scope-unresolved'
    }
    return questionAnswerRefusal(rule, COVERED_KIND[source.kind], context)
  }

  private async contextOf(
    source: Exclude<QuestionSource, { kind: 'inbox-item' }>,
    hostId: string
  ): Promise<AvatarRuleContext> {
    const none = { workstreamId: null, repoId: null, projectId: null }
    if (source.kind === 'heimdall-question' || source.kind === 'heimdall-escalation') {
      const { context } = await resolveAvatarTarget(this.deps.rpc, {
        kind: 'watcher',
        id: source.watcherId,
        hostId,
        repoId: null
      })
      return context
    }
    if (source.kind === 'agent-question') {
      const worktree = await chatWorktree(this.deps.rpc, hostId, source.sessionId)
      if (worktree === null) {
        return none
      }
      const { context } = await resolveAvatarTarget(this.deps.rpc, {
        kind: 'worktree',
        id: worktree.worktreeId,
        hostId,
        repoId: null
      })
      return context
    }
    return none
  }

  /** Sends the answer. `ruleId` is set only when the rule check passed. */
  async answer(call: AvatarQuestionAnswer, hostId: string, ruleCovers: boolean): Promise<unknown> {
    const { source, answer } = call
    const body = answerText(answer)
    switch (source.kind) {
      case 'inbox-item':
        return ruleCovers && call.ruleId !== undefined
          ? this.deps.settlement.settle({ itemId: source.itemId, ruleId: call.ruleId, answer })
          : this.answerApprovedItem(source.itemId, answer)
      case 'heimdall-question':
        return this.heimdallCommand(hostId, source.watcherId, {
          kind: 'answer-question',
          messageId: source.messageId,
          body
        })
      case 'heimdall-escalation':
        return this.answerEscalation(hostId, source.watcherId, source.escalationId, body)
      case 'orchestration-gate':
        throw new AvatarGateError('avatar_verb_refused', GATE_NOT_ANSWERABLE, {
          gateId: source.gateId
        })
      case 'agent-question': {
        const request = (await readPendingRequests(this.deps.rpc, hostId, source.sessionId)).find(
          (candidate) => candidate.itemId === source.requestId
        )
        if (request === undefined || request.body.kind !== 'question') {
          throw new AvatarGateError('avatar_verb_refused', 'That question is no longer waiting.', {
            sessionId: source.sessionId
          })
        }
        return respondToChatQuestion(this.deps.rpc, hostId, source.sessionId, request, answer)
      }
    }
  }

  private async answerEscalation(
    hostId: string,
    watcherId: string,
    escalationId: string,
    body: string
  ): Promise<unknown> {
    if (body !== '') {
      const shown = this.deps.stores.inbox
        .listByState(['held', 'batched', 'direct', 'delivered-direct'])
        .find((item) => {
          const key = parseHoldKey(item.holdKey)
          return (
            item.hostId === hostId &&
            key?.kind === 'heimdall' &&
            key.watcherId === watcherId &&
            key.entryId === escalationId
          )
        })
      const guarded = await answerWaitingEscalation(
        (method, params) => this.deps.rpc.call(hostId, method, params),
        {
          watcherId,
          escalationId,
          body,
          operationId: `avatar:${randomUUID()}`,
          shownAtMs: shown?.createdAt ?? null
        }
      )
      if (guarded.status === 'not-waiting') {
        throw new AvatarGateError('avatar_verb_refused', guarded.detail, { watcherId })
      }
      if (guarded.status === 'sent') {
        if (guarded.outcome.status !== 'applied') {
          throw new AvatarGateError('avatar_verb_refused', guarded.outcome.detail, { watcherId })
        }
        return guarded.outcome
      }
    }
    return this.heimdallCommand(hostId, watcherId, {
      kind: 'answer-escalation',
      escalationId,
      body
    })
  }

  private async heimdallCommand(
    hostId: string,
    watcherId: string,
    command: Record<string, unknown>
  ): Promise<unknown> {
    if (command.body === '') {
      throw new AvatarGateError('avatar_verb_refused', 'That question needs a written answer.')
    }
    return this.deps.rpc.call(hostId, 'heimdall:command', {
      target: localWatcherTarget(watcherId),
      expectedOwner: await readHeimdallFence(this.deps.rpc, hostId, watcherId),
      command
    })
  }

  /** An item's answer you approved on its card, with no rule behind it. */
  private async answerApprovedItem(itemId: string, answer: AvatarItemAnswer): Promise<unknown> {
    const { stores, rpc, hold } = this.deps
    const item = stores.inbox.get(itemId)
    if (item === null) {
      throw new AvatarGateError('avatar_verb_refused', `No item ${itemId}.`, { itemId })
    }
    let actions: string[]
    try {
      actions = await runItemAction(
        (hostId, method, params) => rpc.call(hostId, method, params),
        item,
        answer,
        'settle',
        true
      )
    } catch (error) {
      if (error instanceof AvatarItemActionError) {
        throw new AvatarGateError('avatar_cannot_settle', error.message, {
          reason: error.reason,
          itemId
        })
      }
      throw error
    }
    const [resolved] = stores.inbox.transition(
      [item.id],
      ['held', 'batched', 'direct'],
      (current) => ({
        ...current,
        state: 'resolved'
      })
    )
    await hold.release([item.id], 'resolved-elsewhere')
    stores.log.append({
      kind: 'action',
      target: null,
      body: { verb: 'question.answer', itemId: item.id, actions, approved: true }
    })
    return { item: resolved ?? item }
  }
}
