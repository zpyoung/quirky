import {
  NATIVE_CHAT_OWNER_PRODUCER,
  NATIVE_CHAT_ROOT_PRODUCER,
  nativeChatProducerKey,
  nativeChatTranscriptKey,
  planNativeChatTranscript,
  type NativeChatTranscriptEntry,
  type NativeChatTranscriptEntryKind,
  type NativeChatTranscriptRow
} from '../../../../shared/native-chat-transcript-plan'
import { agentJournalItemSubagentId } from '../../../../shared/agent-session-journal-producer'
import { isChatReviewPresentation } from '../../../../shared/native-chat-review'
import { chatCallStepItemId, type ChatBlock, type ChatTurn, type RenderItemOf } from './chat-turns'

/** What one planned key draws from: the turn's own message, a block, or one call of an activity. */
export type ChatTranscriptSource =
  | { kind: 'user'; turn: ChatTurn }
  | { kind: 'block'; block: ChatBlock }
  | { kind: 'call'; call: RenderItemOf<'tool-call'> }

export type ChatTranscriptPlan = {
  /** Each turn's rows in display order, stamps included. */
  rowsByTurn: ReadonlyMap<string, readonly NativeChatTranscriptRow[]>
  sources: ReadonlyMap<string, ChatTranscriptSource>
}

/** The journal identity a block draws, unique within its turn. */
export function chatBlockIdentity(block: ChatBlock, turnKey: string): string {
  switch (block.type) {
    case 'prose':
    case 'reasoning':
      return block.itemId
    case 'activity':
      return `activity-${block.calls[0]?.itemId ?? turnKey}`
    case 'agents':
      return `agents-${turnKey}`
    case 'workstream-activity':
      return `workstream-activity-${block.entry.at}-${block.entry.kind}`
    case 'workstream-decision-batch':
      return `workstream-decision-batch-${block.workstreamId}-${block.batchId}`
    case 'workstream-settled-for-you':
      return `workstream-settled-for-you-${block.workstreamId}-${block.decisionId}`
    case 'avatar-day':
      return `avatar-day-${block.dayStart}`
    case 'avatar-action':
    case 'avatar-settled':
      return `avatar-log-${block.entry.id}`
    case 'avatar-batch':
      return `avatar-batch-${block.batchId}`
    case 'avatar-bot-draft':
      return `avatar-bot-draft-${block.draft.id}`
    case 'avatar-refreshed':
      return `avatar-refreshed-${block.itemId}`
    case 'avatar-rule-suggestion':
    case 'avatar-rule-confirm':
      return `${block.type}-${block.rule.id}`
    case 'ask':
    case 'changes':
    case 'error':
    case 'file-change':
    case 'fork':
    case 'mode':
    case 'plan':
    case 'mention':
    case 'skill-use':
    case 'status':
    case 'switch':
    case 'test-result':
    case 'visual':
    case 'brainstorm-step':
    case 'peer-card':
    case 'debate-round':
    case 'open-point':
      return block.item.itemId
  }
}

function blockKind(block: ChatBlock): NativeChatTranscriptEntryKind {
  switch (block.type) {
    case 'prose':
      return 'prose'
    case 'reasoning':
      return 'thought'
    case 'activity':
      return 'tool'
    case 'skill-use':
      return 'skill'
    case 'ask':
      return block.item.body.kind === 'approval' ? 'approval' : 'question'
    case 'switch':
    case 'mode':
    case 'fork':
      return 'notice'
    case 'status':
      return block.item.body.kind === 'status' &&
        isChatReviewPresentation(block.item.body.presentation)
        ? 'card'
        : 'notice'
    case 'file-change':
    case 'test-result':
    case 'changes':
    case 'plan':
    case 'visual':
    case 'brainstorm-step':
    case 'agents':
    case 'mention':
    case 'peer-card':
    case 'debate-round':
    case 'open-point':
    case 'error':
    case 'workstream-activity':
    case 'workstream-decision-batch':
    case 'workstream-settled-for-you':
    case 'avatar-day':
    case 'avatar-action':
    case 'avatar-batch':
    case 'avatar-bot-draft':
    case 'avatar-settled':
    case 'avatar-refreshed':
    case 'avatar-rule-suggestion':
    case 'avatar-rule-confirm':
      return 'card'
  }
}

/** When the host first saw what a block draws, for a run's closing boundary. */
function blockObservedAt(block: ChatBlock): number | undefined {
  if ('item' in block) {
    return block.item.observedAt
  }
  switch (block.type) {
    case 'prose':
    case 'reasoning':
      return block.observedAt
    case 'activity':
      return block.calls[0]?.observedAt
    case 'avatar-bot-draft':
      return block.draft.createdAt
    case 'agents':
    case 'workstream-activity':
    case 'workstream-decision-batch':
    case 'workstream-settled-for-you':
    case 'avatar-day':
    case 'avatar-action':
    case 'avatar-batch':
    case 'avatar-settled':
    case 'avatar-refreshed':
    case 'avatar-rule-suggestion':
    case 'avatar-rule-confirm':
      return undefined
  }
}

/** The ids a test result can name each call a turn draws as a step by: the provider's call id,
 *  else the journal item's own, as the host derives it. */
function stepCallIds(blocks: readonly ChatBlock[]): Set<string> {
  const ids = new Set<string>()
  for (const block of blocks) {
    if (block.type !== 'activity') {
      continue
    }
    for (const call of block.calls) {
      if (call.body.callId !== undefined) {
        ids.add(call.body.callId)
      } else {
        ids.add(block.firstItemIds?.get(call.itemId) ?? call.itemId)
      }
    }
  }
  return ids
}

function blockProducer(block: ChatBlock): string {
  return 'item' in block
    ? nativeChatProducerKey(agentJournalItemSubagentId(block.item))
    : NATIVE_CHAT_ROOT_PRODUCER
}

/**
 * The desktop's turns as the shared planner reads them: the owner's message, then every block in
 * journal order, with each call of an activity as its own step. Keys follow the session, journal
 * epoch, turn, producer and item, so a block keeps its key as revisions and older pages arrive.
 * A test result whose call the turn draws as a step draws nothing, so it neither splits that run
 * nor shows the call's failure a second time.
 */
export function planChatTranscript(
  turns: readonly ChatTurn[],
  scope: { sessionId: string; epoch: string | number | null | undefined }
): ChatTranscriptPlan {
  const sources = new Map<string, ChatTranscriptSource>()
  const entries: NativeChatTranscriptEntry[] = []
  for (const turn of turns) {
    const keyOf = (producerKey: string, itemId: string, part?: number): string =>
      nativeChatTranscriptKey({
        sessionId: scope.sessionId,
        epoch: scope.epoch,
        turnKey: turn.key,
        producerKey,
        itemId,
        ...(part === undefined ? {} : { part })
      })
    const push = (
      key: string,
      kind: NativeChatTranscriptEntryKind,
      producerKey: string,
      source: ChatTranscriptSource,
      extra: Partial<NativeChatTranscriptEntry> = {}
    ): void => {
      sources.set(key, source)
      entries.push({ key, turnKey: turn.key, producerKey, kind, ...extra })
    }
    const drawnKeys = new Map<string, number>()
    const callIds = stepCallIds(turn.blocks)
    const lead = turn.blocks.findIndex((block) => block.type !== 'avatar-day')
    const leading = lead === -1 ? turn.blocks : turn.blocks.slice(0, lead)
    const rest = lead === -1 ? [] : turn.blocks.slice(lead)
    const pushBlock = (block: ChatBlock): void => {
      const producerKey = blockProducer(block)
      if (block.type === 'activity') {
        for (const call of block.calls) {
          push(
            keyOf(producerKey, chatCallStepItemId(block, call)),
            'tool',
            producerKey,
            { kind: 'call', call },
            {
              observedAt: call.observedAt
            }
          )
        }
        return
      }
      // a test result restates its own call's output, which that call's step already shows
      const kind =
        block.type === 'test-result' && callIds.has(block.item.body.callId)
          ? 'invisible'
          : blockKind(block)
      const identity = chatBlockIdentity(block, turn.key)
      const part = block.type === 'prose' ? block.part : undefined
      const first = keyOf(producerKey, identity, part)
      // two blocks with one identity, such as workstream entries at the same moment, keep both rows
      const repeat = drawnKeys.get(first) ?? 0
      drawnKeys.set(first, repeat + 1)
      const key = repeat === 0 ? first : keyOf(producerKey, `${identity}~${repeat}`, part)
      const answered =
        block.type === 'ask' ? { answered: block.item.body.resolution.state !== 'pending' } : {}
      const observedAt = blockObservedAt(block)
      push(
        key,
        kind,
        producerKey,
        { kind: 'block', block },
        {
          ...answered,
          ...(observedAt === undefined ? {} : { observedAt })
        }
      )
    }
    leading.forEach(pushBlock)
    if (turn.user) {
      push(
        keyOf(NATIVE_CHAT_OWNER_PRODUCER, turn.user.itemId),
        'prose',
        NATIVE_CHAT_OWNER_PRODUCER,
        { kind: 'user', turn },
        { observedAt: turn.user.observedAt }
      )
    }
    rest.forEach(pushBlock)
  }
  const rowsByTurn = new Map<string, NativeChatTranscriptRow[]>()
  const turnEndedAt = new Map<string, number>()
  for (const turn of turns) {
    if (turn.end?.completedAt !== undefined) {
      turnEndedAt.set(turn.key, turn.end.completedAt)
    }
  }
  const rows = planNativeChatTranscript(entries, {
    turnStarts: turns.map((turn) => ({ turnKey: turn.key, at: turn.startedAt })),
    turnEndedAt
  })
  for (const row of rows) {
    const list = rowsByTurn.get(row.turnKey)
    if (list) {
      list.push(row)
    } else {
      rowsByTurn.set(row.turnKey, [row])
    }
  }
  return { rowsByTurn, sources }
}
