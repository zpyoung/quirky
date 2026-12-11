import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnLifecycle
} from '../../../../shared/agent-session-journal-types'
import { isChatReviewPresentation } from '../../../../shared/native-chat-review'
import { isRootAgentJournalItem } from '../../../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../../shared/agent-session-turn-record'
import { agentTurnVerdict } from '../../../../shared/agent-turn-outcome'
import { namedSubagents, subagentItemBlock } from '../../../../shared/native-chat-subagent-items'
import { withoutSubagentGroupTwins } from '../../../../shared/native-chat-subagent-summary'
import { claimBackgroundTaskTwins } from '../../../../shared/native-chat-background-task-row'
import { isAskUserQuestionTool } from '../../../../shared/agent-question-answered-intent'
import { parseAskFromToolInput } from '../../../../shared/native-chat-ask'
import { structuredQuestionKey } from '../../../../shared/structured-agent-question-projection'
import {
  nativeChatTaskSightings,
  type NativeChatTaskSighting
} from '../../../../shared/native-chat-task-roster'
import type { ActivityEntry } from '../../../../shared/fork-workstreams/workstream-types'
import type { NativeChatBlock } from '../../../../shared/native-chat-types'
import type { AvatarLogEntry, AvatarRule, InboxItem } from '../../../../shared/avatar/avatar-types'
import { markPausedOwnerConsults, stackPeerCardsInFinishOrder } from './peer-card-stacking'
import { OwnerConsultTurns } from './owner-consult-turns'

export type RenderItemOf<K extends AgentJournalItemBody['kind']> = AgentJournalRenderItem & {
  body: Extract<AgentJournalItemBody, { kind: K }>
}

export type ChatTurnEnd = {
  state: 'done' | 'stopped' | 'failed' | 'interrupted'
  durationMs?: number
  /** The host's clock when the turn was seen to end; absent when the end was not verified. */
  completedAt?: number
}

export type ChatBlock =
  | {
      type: 'prose'
      itemId: string
      /** Which of the item's text blocks this is; each block draws as its own bubble. */
      part: number
      text: string
      streaming: boolean
      /** Host clock when the reply item was first seen. */
      observedAt: number
    }
  | {
      type: 'reasoning'
      itemId: string
      text: string
      streaming: boolean
      durationMs?: number
      observedAt: number
      completedAt?: number
    }
  | {
      type: 'activity'
      calls: RenderItemOf<'tool-call'>[]
      /** A call revised by a later journal item: the first item's id, by the newest item's id. */
      firstItemIds?: Map<string, string>
    }
  | { type: 'file-change'; item: RenderItemOf<'diff'> }
  | { type: 'test-result'; item: RenderItemOf<'test-result'> }
  | { type: 'ask'; item: RenderItemOf<'approval'> | RenderItemOf<'question'> }
  | { type: 'changes'; item: RenderItemOf<'turn-changes'> }
  | { type: 'plan'; item: RenderItemOf<'plan'> }
  | { type: 'visual'; item: RenderItemOf<'visual'> }
  | { type: 'brainstorm-step'; item: RenderItemOf<'brainstorm-step'> }
  | {
      type: 'agents'
      /** The subagents this card lists, first seen in this turn. */
      agentIds: string[]
      /** Every journal report of the tasks this card lists, subagents and background tasks
       *  alike, in journal order, wherever a later report sat. */
      tasks: NativeChatTaskSighting[]
    }
  | { type: 'mode'; item: RenderItemOf<'mode'> }
  | { type: 'fork'; item: RenderItemOf<'fork'> }
  | { type: 'switch'; item: RenderItemOf<'switch'> }
  | { type: 'skill-use'; item: RenderItemOf<'skill-use'> }
  | { type: 'mention'; item: RenderItemOf<'mention'> }
  | {
      type: 'peer-card'
      item: RenderItemOf<'peer-card'>
      /** The last card of an owner's consult that a failed peer paused before its lead turn. */
      continueToLead: boolean
    }
  | {
      type: 'debate-round'
      item: RenderItemOf<'debate-round'>
      /** The debate's newest round, the one its controls act on. */
      latest: boolean
    }
  | { type: 'open-point'; item: RenderItemOf<'open-point'> }
  | { type: 'status'; item: RenderItemOf<'status'> | RenderItemOf<'message'> }
  | { type: 'error'; item: RenderItemOf<'status'> }
  | { type: 'workstream-activity'; entry: ActivityEntry }
  | { type: 'workstream-decision-batch'; workstreamId: string; batchId: string }
  | { type: 'workstream-settled-for-you'; workstreamId: string; decisionId: string }
  | { type: 'avatar-day'; dayStart: number; recap: AvatarDayRecap }
  | { type: 'avatar-action'; entry: AvatarLogEntry }
  | { type: 'avatar-batch'; batchId: string; at: number; itemIds: string[]; items: InboxItem[] }
  | { type: 'avatar-settled'; entry: AvatarLogEntry; reopened: boolean }
  | { type: 'avatar-refreshed'; itemId: string; at: number }
  | { type: 'avatar-rule-suggestion'; rule: AvatarRule }
  | { type: 'avatar-rule-confirm'; rule: AvatarRule }

/** What the avatar's log holds between the previous turn and the first turn of a new local day. */
export type AvatarDayRecap = {
  /** Start of the window the counts cover, or null when it reaches back to the first entry. */
  since: number | null
  actions: number
  passed: number
  settled: number
  refused: number
  youActed: number
}

export type ChatTurn = {
  key: string
  at: number
  /** When the turn began: the record's start, else the send, else its first row. */
  startedAt: number
  user: AgentJournalRenderItem | null
  blocks: ChatBlock[]
  end: ChatTurnEnd | null
  /** The harness that made this turn. */
  agent: string
  /** A later switch moved the chat off the harness that made this turn. */
  beforeSwitch: boolean
  /** The chat has changed harness at least once, so each turn says which one made it. */
  switched: boolean
  /** How many turns follow this one; what a rewind to it would remove. */
  laterTurns: number
  /** The host's record says the turn is still running, which `end: null` alone cannot tell from
   *  a turn with no record. */
  recordRunning: boolean
  /** The host's turn id from the turn's record, or null when the turn has no record. */
  turnId: string | null
}

function isKind<K extends AgentJournalItemBody['kind']>(
  item: AgentJournalRenderItem,
  kind: K
): item is RenderItemOf<K> {
  return item.body.kind === kind
}

type Draft = {
  turn: ChatTurn
  agents: Extract<ChatBlock, { type: 'agents' }> | null
  /** Switches the chat had made when this turn opened. */
  switchesBefore: number
}

/** Whether `next` is a later write of the same identity as `held`: by revision, then by the
 *  identity's own counter, then by journal order. */
function supersedes(
  next: AgentJournalRenderItem,
  held: AgentJournalRenderItem,
  counter: (item: AgentJournalRenderItem) => number
): boolean {
  if (next.revision !== held.revision) {
    return next.revision > held.revision
  }
  if (counter(next) !== counter(held)) {
    return counter(next) > counter(held)
  }
  return next.sequence >= held.sequence
}

const noCounter = (): number => 0
const versionOf = (item: AgentJournalRenderItem): number =>
  item.body.kind === 'plan' || item.body.kind === 'visual' ? item.body.version : 0

function endOf(record: AgentJournalTurnLifecycle): ChatTurnEnd | null {
  if (record.state === 'running') {
    return null
  }
  const verdict = agentTurnVerdict({ state: record.state, outcome: record.outcome ?? null })
  const start = record.startedAt ?? record.requestedAt
  const durationMs =
    record.durationMs ??
    (record.completedAt !== undefined && start !== undefined
      ? Math.max(0, record.completedAt - start)
      : undefined)
  const state: ChatTurnEnd['state'] =
    verdict === 'interruption' || verdict === 'unconfirmed'
      ? 'interrupted'
      : verdict === 'failure'
        ? 'failed'
        : verdict === 'cancellation' || verdict === 'superseded'
          ? 'stopped'
          : 'done'
  const { completedAt } = record
  return {
    state,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(verdict === 'unconfirmed' || completedAt === undefined ? {} : { completedAt })
  }
}

function pushAgents(draft: Draft): Extract<ChatBlock, { type: 'agents' }> {
  const block: Extract<ChatBlock, { type: 'agents' }> = { type: 'agents', agentIds: [], tasks: [] }
  draft.turn.blocks.push(block)
  return block
}

/** The calls a background task's row names as the one that started it; the task card stands for
 *  each, so its activity never draws it as well. */
function taskSpawnCallIds(items: readonly AgentJournalRenderItem[]): Set<string> {
  const ids = new Set<string>()
  for (const item of items) {
    if (item.body.kind !== 'message') {
      continue
    }
    for (const block of item.body.blocks) {
      if (block.type === 'background-task' && block.parentToolUseId !== undefined) {
        ids.add(block.parentToolUseId)
      }
    }
  }
  return ids
}

/** Approvals a plan item answers beside its plan, which the plan panel owns. */
export function planApprovalIds(items: readonly AgentJournalRenderItem[]): Set<string> {
  const ids = new Set<string>()
  for (const item of items) {
    if (item.body.kind === 'plan' && item.body.approvalItemId !== undefined) {
      ids.add(item.body.approvalItemId)
    }
  }
  return ids
}

/** Text of a message's blocks, joined, or the empty string when it has none. */
function textOf(blocks: readonly NativeChatBlock[]): string {
  return blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n\n')
}

/** A reply's text blocks that hold words, each with its place among the item's text blocks, so a
 *  block keeps its ordinal as later blocks arrive. */
function proseParts(blocks: readonly NativeChatBlock[]): { part: number; text: string }[] {
  return blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .flatMap((text, part) => (text.trim() === '' ? [] : [{ part, text }]))
}

/**
 * The journal as turns. A user message opens a turn, and rows before the first one go in a turn
 * with no user. Everything else lands in the open turn in journal order, with one block per
 * identity: tool calls by `callId`, test results by `callId`, plans by version, visuals by view,
 * brainstorm steps by step, pings by direction and ping id, and changes by turn, each holding its
 * newest revision where it first appeared. Rows a subagent
 * produced stay out except the roster blocks that name subagents. Those and background task rows
 * gather into one `agents` block in the turn that first names each task, which later reports of
 * the task join without moving it; the call that started a background task draws only there.
 *
 * Each turn also names the harness that made it: the one a switch row before it entered, and before
 * any switch the one the first switch left, which is `sessionAgent` when the chat never switched.
 */
export function projectChatTurns(
  items: readonly AgentJournalRenderItem[],
  options: { sessionAgent: string }
): ChatTurn[] {
  const drafts: Draft[] = []
  const hiddenApprovals = planApprovalIds(items)
  const spawnCalls = taskSpawnCallIds(items)
  const taskCards = new Map<string, Extract<ChatBlock, { type: 'agents' }>>()
  const draftByUserItem = new Map<string, Draft>()
  const turnRecords: {
    itemId: string
    record: AgentJournalTurnLifecycle
    fallback: Draft | undefined
  }[] = []
  const reviewBlocks: { draft: Draft; item: RenderItemOf<'status'> }[] = []
  const calls = new Map<
    string,
    {
      item: RenderItemOf<'tool-call'>
      firstItemId: string
      block: Extract<ChatBlock, { type: 'activity' }>
    }
  >()
  const identities = new Map<
    string,
    { item: AgentJournalRenderItem; apply: (next: AgentJournalRenderItem) => void }
  >()

  const peerCards: Extract<ChatBlock, { type: 'peer-card' }>[] = []
  const ownerConsults = new OwnerConsultTurns<Draft>()
  const latestRounds = new Map<string, Extract<ChatBlock, { type: 'debate-round' }>>()
  let lastLeadSequence = -1

  let segmentAgent = firstSwitchSource(items) ?? options.sessionAgent
  let switchCount = 0

  const open = (first: AgentJournalRenderItem, user: AgentJournalRenderItem | null): Draft => {
    const draft: Draft = {
      turn: {
        key: user ? `turn-${user.itemId}` : `lead-${first.itemId}`,
        at: first.observedAt,
        startedAt: first.observedAt,
        user,
        blocks: [],
        end: null,
        agent: segmentAgent,
        beforeSwitch: false,
        switched: false,
        laterTurns: 0,
        recordRunning: false,
        turnId: null
      },
      agents: null,
      switchesBefore: switchCount
    }
    drafts.push(draft)
    if (user) {
      draftByUserItem.set(user.itemId, draft)
    }
    return draft
  }
  const current = (first: AgentJournalRenderItem): Draft => drafts.at(-1) ?? open(first, null)

  // a later write of a held identity replaces the item where its first write drew
  const revise = (
    identity: string,
    counter: (item: AgentJournalRenderItem) => number,
    item: AgentJournalRenderItem
  ): boolean => {
    const held = identities.get(identity)
    if (!held) {
      return false
    }
    if (supersedes(item, held.item, counter)) {
      held.apply(item)
      held.item = item
    }
    return true
  }
  const track = <K extends AgentJournalItemBody['kind']>(
    kind: K,
    identity: string,
    item: RenderItemOf<K>,
    block: { item: RenderItemOf<K> }
  ): void => {
    identities.set(identity, {
      item,
      apply: (next) => {
        if (isKind(next, kind)) {
          block.item = next
        }
      }
    })
  }

  for (const item of items) {
    const { body } = item
    const root = isRootAgentJournalItem(item)

    if (isKind(item, 'message') && item.body.role === 'user') {
      if (root) {
        const awaiting = ownerConsults.claim(drafts.at(-1), textOf(item.body.blocks))
        if (awaiting) {
          awaiting.turn.user = item
          draftByUserItem.set(item.itemId, awaiting)
        } else {
          open(item, item)
        }
        lastLeadSequence = item.sequence
      }
      continue
    }
    const record = readAgentJournalTurn(body)
    if (record) {
      if (root) {
        turnRecords.push({ itemId: item.itemId, record, fallback: drafts.at(-1) })
        lastLeadSequence = Math.max(lastLeadSequence, item.sequence)
      }
      continue
    }

    if (isKind(item, 'message')) {
      const draft = current(item)
      const singleSubagent = subagentItemBlock(item.body)
      let hasGroup = false
      for (const block of item.body.blocks) {
        hasGroup ||= block.type === 'subagent-group' && block.agents.length > 0
        if (block.type === 'subagent' || block.type === 'subagent-group') {
          for (const entry of namedSubagents(block)) {
            if (!taskCards.has(entry.id)) {
              draft.agents ??= pushAgents(draft)
              draft.agents.agentIds.push(entry.id)
            }
          }
        }
        for (const sighting of nativeChatTaskSightings([block], draft.turn.key)) {
          const card = taskCards.get(sighting.id) ?? (draft.agents ??= pushAgents(draft))
          taskCards.set(sighting.id, card)
          card.tasks.push(sighting)
        }
      }
      if (!root) {
        continue
      }
      const { twinTextIndexes } = claimBackgroundTaskTwins(item.body.blocks)
      const sourceBlocks =
        twinTextIndexes.size === 0
          ? item.body.blocks
          : item.body.blocks.filter((_, index) => !twinTextIndexes.has(index))
      const blocks = singleSubagent
        ? sourceBlocks.filter((block) => {
            if (block.type !== 'text') {
              return true
            }
            const { label } = singleSubagent
            return (
              block.text !== `Kicked off subagent ${label}` &&
              block.text.replace(/ \((?:failed|stopped|unverifiable)\)$/, '') !==
                `Ran subagent ${label}`
            )
          })
        : hasGroup
          ? withoutSubagentGroupTwins(sourceBlocks)
          : sourceBlocks
      if (item.body.role === 'assistant') {
        const streaming = item.body.state === 'running'
        const parts = proseParts(blocks)
        if (parts.length === 0 && streaming) {
          parts.push({ part: 0, text: '' })
        }
        for (const [index, { part, text }] of parts.entries()) {
          draft.turn.blocks.push({
            type: 'prose',
            itemId: item.itemId,
            part,
            text,
            streaming: streaming && index === parts.length - 1,
            observedAt: item.observedAt
          })
        }
      } else if (item.body.role === 'reasoning') {
        const text = textOf(blocks)
        const streaming = item.body.state === 'running'
        if (text.trim() !== '' || streaming) {
          const { completedAt } = item.body
          draft.turn.blocks.push({
            type: 'reasoning',
            itemId: item.itemId,
            text,
            streaming,
            observedAt: item.observedAt,
            ...(completedAt === undefined
              ? {}
              : { durationMs: Math.max(0, completedAt - item.observedAt), completedAt })
          })
        }
      } else if (item.body.role === 'system' && textOf(blocks).trim() !== '') {
        draft.turn.blocks.push({
          type: 'status',
          item: blocks === item.body.blocks ? item : { ...item, body: { ...item.body, blocks } }
        })
      }
      continue
    }

    if (isKind(item, 'approval') || isKind(item, 'question')) {
      if (!hiddenApprovals.has(item.itemId)) {
        current(item).turn.blocks.push({ type: 'ask', item })
      }
      continue
    }
    if (isKind(item, 'brainstorm-step')) {
      const identity = `brainstorm-step:${item.body.brainstormId}:${item.body.stepId}`
      if (!revise(identity, noCounter, item)) {
        const block = { type: 'brainstorm-step' as const, item }
        current(item).turn.blocks.push(block)
        track('brainstorm-step', identity, item, block)
      }
      continue
    }
    if (!root) {
      continue
    }

    if (isKind(item, 'tool-call')) {
      const key = item.body.callId
      if (key !== undefined && spawnCalls.has(key)) {
        continue
      }
      const held = key === undefined ? undefined : calls.get(key)
      if (held) {
        if (supersedes(item, held.item, noCounter)) {
          const { block } = held
          block.calls[block.calls.indexOf(held.item)] = item
          held.item = item
          if (item.itemId !== held.firstItemId) {
            ;(block.firstItemIds ??= new Map()).set(item.itemId, held.firstItemId)
          }
        }
        continue
      }
      const turn = current(item).turn
      const last = turn.blocks.at(-1)
      const block: Extract<ChatBlock, { type: 'activity' }> =
        last?.type === 'activity' ? last : { type: 'activity', calls: [] }
      if (block !== last) {
        turn.blocks.push(block)
      }
      block.calls.push(item)
      if (key !== undefined) {
        calls.set(key, { item, firstItemId: item.itemId, block })
      }
    } else if (isKind(item, 'diff')) {
      current(item).turn.blocks.push({ type: 'file-change', item })
    } else if (isKind(item, 'test-result')) {
      const identity = `test:${item.body.callId}`
      if (!revise(identity, noCounter, item)) {
        const block = { type: 'test-result' as const, item }
        current(item).turn.blocks.push(block)
        track('test-result', identity, item, block)
      }
    } else if (isKind(item, 'turn-changes')) {
      const identity = `changes:${item.body.turnId}`
      if (!revise(identity, noCounter, item)) {
        const block = { type: 'changes' as const, item }
        current(item).turn.blocks.push(block)
        track('turn-changes', identity, item, block)
      }
    } else if (isKind(item, 'plan')) {
      const identity = `plan:${item.body.version}`
      if (!revise(identity, versionOf, item)) {
        const block = { type: 'plan' as const, item }
        current(item).turn.blocks.push(block)
        track('plan', identity, item, block)
      }
    } else if (isKind(item, 'visual')) {
      const identity = `visual:${item.body.viewId}`
      if (!revise(identity, versionOf, item)) {
        const block = { type: 'visual' as const, item }
        current(item).turn.blocks.push(block)
        track('visual', identity, item, block)
      }
    } else if (isKind(item, 'mode')) {
      current(item).turn.blocks.push({ type: 'mode', item })
    } else if (isKind(item, 'fork')) {
      current(item).turn.blocks.push({ type: 'fork', item })
    } else if (isKind(item, 'switch')) {
      const identity = `switch:${item.itemId}`
      if (!revise(identity, noCounter, item)) {
        const block = { type: 'switch' as const, item }
        current(item).turn.blocks.push(block)
        track('switch', identity, item, block)
        segmentAgent = item.body.toAgent
        switchCount += 1
      }
    } else if (isKind(item, 'peer-card')) {
      const identity = `peer-card:${item.itemId}`
      if (!revise(identity, noCounter, item)) {
        const block = { type: 'peer-card' as const, item, continueToLead: false }
        const draft = OwnerConsultTurns.owns(item.body)
          ? ownerConsults.turnFor(item.body, () => open(item, null))
          : current(item)
        draft.turn.blocks.push(block)
        track('peer-card', identity, item, block)
        peerCards.push(block)
      }
    } else if (isKind(item, 'debate-round')) {
      const identity = `debate-round:${item.itemId}`
      if (!revise(identity, noCounter, item)) {
        const block = { type: 'debate-round' as const, item, latest: true }
        current(item).turn.blocks.push(block)
        track('debate-round', identity, item, block)
        const previous = latestRounds.get(item.body.debateId)
        if (previous) {
          previous.latest = false
        }
        latestRounds.set(item.body.debateId, block)
      }
    } else if (isKind(item, 'open-point')) {
      const identity = `open-point:${item.itemId}`
      if (!revise(identity, noCounter, item)) {
        const block = { type: 'open-point' as const, item }
        current(item).turn.blocks.push(block)
        track('open-point', identity, item, block)
      }
    } else if (isKind(item, 'skill-use')) {
      current(item).turn.blocks.push({ type: 'skill-use', item })
    } else if (isKind(item, 'mention')) {
      const identity = `mention:${item.body.direction}:${item.body.pingId}`
      if (!revise(identity, noCounter, item)) {
        const block = { type: 'mention' as const, item }
        current(item).turn.blocks.push(block)
        track('mention', identity, item, block)
      }
    } else if (isKind(item, 'status')) {
      if (isChatReviewPresentation(item.body.presentation)) {
        reviewBlocks.push({ draft: current(item), item })
        continue
      }
      current(item).turn.blocks.push(
        item.body.failure ? { type: 'error', item } : { type: 'status', item }
      )
    }
  }

  for (const draft of drafts) {
    stackPeerCardsInFinishOrder(draft.turn.blocks)
  }
  markPausedOwnerConsults(peerCards, lastLeadSequence)
  const draftByTurnItem = new Map<string, Draft>()
  for (const { itemId, record, fallback } of turnRecords) {
    const draft =
      (record.userItemId ? draftByUserItem.get(record.userItemId) : undefined) ?? fallback
    if (draft) {
      draftByTurnItem.set(itemId, draft)
      draft.turn.end = endOf(record)
      draft.turn.recordRunning = record.state === 'running'
      draft.turn.turnId = record.turnId
      draft.turn.startedAt = record.startedAt ?? record.requestedAt ?? draft.turn.at
    }
  }
  for (const { draft, item } of reviewBlocks) {
    const scope = item.turnScope
    const owner = scope?.kind === 'turn' ? (draftByTurnItem.get(scope.turnItemId) ?? draft) : draft
    owner.turn.blocks.push({ type: 'status', item })
  }
  return drafts.map(({ turn, switchesBefore }, index) => ({
    ...turn,
    blocks: foldMarkers(withoutPromptedAskCalls(turn.blocks)),
    beforeSwitch: switchesBefore < switchCount,
    switched: switchCount > 0,
    laterTurns: drafts.length - 1 - index
  }))
}

/** The harness the chat started on, named by its first switch row; undefined when it never switched. */
function firstSwitchSource(items: readonly AgentJournalRenderItem[]): string | undefined {
  for (const item of items) {
    if (item.body.kind === 'switch' && isRootAgentJournalItem(item)) {
      return item.body.fromAgent
    }
  }
  return undefined
}

/** A turn's blocks less one AskUserQuestion call per question prompt that asks the same, since the
 *  prompt's receipt already says what was asked and answered. */
function withoutPromptedAskCalls(blocks: ChatBlock[]): ChatBlock[] {
  const prompted = new Map<string, number>()
  for (const block of blocks) {
    if (block.type !== 'ask' || block.item.body.kind !== 'question') {
      continue
    }
    const { body } = block.item
    const key = structuredQuestionKey(body.questions?.length ? body.questions : [body])
    if (key !== null) {
      prompted.set(key, (prompted.get(key) ?? 0) + 1)
    }
  }
  if (prompted.size === 0) {
    return blocks
  }
  const asked = (call: RenderItemOf<'tool-call'>): boolean => {
    if (call.body.state === 'failed' || !isAskUserQuestionTool(call.body.name)) {
      return false
    }
    const prompt = parseAskFromToolInput(call.body.name, call.body.input)
    const key = prompt ? structuredQuestionKey(prompt.questions) : null
    const left = key === null ? 0 : (prompted.get(key) ?? 0)
    if (key === null || left === 0) {
      return false
    }
    prompted.set(key, left - 1)
    return true
  }
  return blocks.flatMap((block): ChatBlock[] => {
    if (block.type !== 'activity') {
      return [block]
    }
    const calls = block.calls.filter((call) => !asked(call))
    return calls.length === block.calls.length
      ? [block]
      : calls.length > 0
        ? [{ ...block, calls }]
        : []
  })
}

/** The journal item a call's step is keyed by: its first revision's, so a revision written as a
 *  separate item keeps the step, its run and any choice made on them. */
export function chatCallStepItemId(
  block: Extract<ChatBlock, { type: 'activity' }>,
  call: RenderItemOf<'tool-call'>
): string {
  return block.firstItemIds?.get(call.itemId) ?? call.itemId
}

/** Adjacent activity blocks (a hidden row between two runs of calls) read as one folded run. */
export function foldMarkers(blocks: ChatBlock[]): ChatBlock[] {
  const folded: ChatBlock[] = []
  for (const block of blocks) {
    const last = folded.at(-1)
    if (block.type === 'activity' && last?.type === 'activity') {
      const firstItemIds =
        last.firstItemIds || block.firstItemIds
          ? new Map([...(last.firstItemIds ?? []), ...(block.firstItemIds ?? [])])
          : undefined
      folded[folded.length - 1] = {
        type: 'activity',
        calls: [...last.calls, ...block.calls],
        ...(firstItemIds ? { firstItemIds } : {})
      }
    } else {
      folded.push(block)
    }
  }
  return folded
}
