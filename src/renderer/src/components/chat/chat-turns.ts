import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import { isChatReviewPresentation } from '../../../../shared/native-chat-review'
import { VERIFICATION_CHECKS_PRESENTATION } from '../../../../shared/verification-checklist'
import { isRootAgentJournalItem } from '../../../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../../shared/agent-session-turn-record'
import { namedSubagents, subagentItemBlock } from '../../../../shared/native-chat-subagent-items'
import { withoutSubagentGroupTwins } from '../../../../shared/native-chat-subagent-summary'
import type { NativeChatBlock } from '../../../../shared/native-chat-types'
import type { AvatarChatBlock } from '../avatar/blocks/avatar-chat-block'
import { markPausedOwnerConsults, stackPeerCardsInFinishOrder } from './peer-card-stacking'
import { OwnerConsultTurns } from './owner-consult-turns'
import { closeTurnsFromRecords, moveAfterAgentTurn, type TurnRecord } from './chat-turn-records'

export type RenderItemOf<K extends AgentJournalItemBody['kind']> = AgentJournalRenderItem & {
  body: Extract<AgentJournalItemBody, { kind: K }>
}

export type ChatTurnEnd = {
  state: 'done' | 'stopped' | 'failed' | 'interrupted'
  durationMs?: number
}

export type ChatBlock =
  | { type: 'prose'; itemId: string; text: string; streaming: boolean }
  | { type: 'reasoning'; itemId: string; text: string; streaming: boolean; durationMs?: number }
  | { type: 'activity'; calls: RenderItemOf<'tool-call'>[] }
  | { type: 'file-change'; item: RenderItemOf<'diff'> }
  | { type: 'test-result'; item: RenderItemOf<'test-result'> }
  | { type: 'ask'; item: RenderItemOf<'approval'> | RenderItemOf<'question'> }
  | { type: 'changes'; item: RenderItemOf<'turn-changes'> }
  | { type: 'plan'; item: RenderItemOf<'plan'> }
  | { type: 'visual'; item: RenderItemOf<'visual'> }
  | { type: 'plugin-workflow'; item: RenderItemOf<'plugin-workflow'> }
  /** `namedBy`: the message rows that named them, kept only for a plugin's view. */
  | { type: 'agents'; agentIds: string[]; namedBy?: AgentJournalRenderItem[] }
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
  | AvatarChatBlock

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
  /** The agent opened this turn itself, with no message of the person's. */
  startedByAgent?: true
  /** Rows of the turn that draw nothing here, kept only for a plugin's view. */
  unlisted?: AgentJournalRenderItem[]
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

function pushAgents(draft: Draft): Extract<ChatBlock, { type: 'agents' }> {
  const block: Extract<ChatBlock, { type: 'agents' }> = { type: 'agents', agentIds: [] }
  draft.turn.blocks.push(block)
  return block
}

function planApprovalIds(items: readonly AgentJournalRenderItem[]): Set<string> {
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

/**
 * The journal as turns. A user message opens a turn, and rows before the first one go in a turn
 * with no user. Everything else lands in the open turn in journal order, with one block per
 * identity: tool calls by `callId`, test results by `callId`, plans by version, visuals by view,
 * workflow steps by step, pings by direction and ping id, and changes by turn, each holding its
 * newest revision where it first appeared. Rows a subagent
 * produced stay out except the roster blocks that name subagents, which gather into one
 * `agents` block per turn; background tasks have their own panel.
 *
 * Each turn also names the harness that made it: the one a switch row before it entered, and before
 * any switch the one the first switch left, which is `sessionAgent` when the chat never switched.
 */
export function projectChatTurns(
  items: readonly AgentJournalRenderItem[],
  options: {
    sessionAgent: string
    /** A plugin's view also asks where the rows it adds belong; the built-in Chat doesn't. */
    view?: { unlisted(item: AgentJournalRenderItem): boolean }
  }
): ChatTurn[] {
  const drafts: Draft[] = []
  const hiddenApprovals = planApprovalIds(items)
  const draftByUserItem = new Map<string, Draft>()
  const turnRecords: TurnRecord<Draft>[] = []
  // Turns the agent started, by record: their rows stay with them when a message arrives mid-turn.
  const agentTurns = new Map<string, Draft>()
  const reviewBlocks: { draft: Draft; item: RenderItemOf<'status'> }[] = []
  const unlistedRows: { draft: Draft | undefined; item: AgentJournalRenderItem }[] = []
  const calls = new Map<
    string,
    { item: RenderItemOf<'tool-call'>; list: RenderItemOf<'tool-call'>[] }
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
  const held = (item: AgentJournalRenderItem): Draft | undefined => {
    const scope = item.turnScope
    const own = scope?.kind === 'turn' ? agentTurns.get(scope.turnItemId) : undefined
    return own ?? drafts.at(-1)
  }
  const current = (first: AgentJournalRenderItem): Draft => held(first) ?? open(first, null)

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
        if (record.startedBy === 'agent') {
          const draft = open(item, null)
          draft.turn.startedByAgent = true
          agentTurns.set(item.itemId, draft)
        } else {
          moveAfterAgentTurn(drafts, record, draftByUserItem)
        }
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
        if (block.type === 'subagent' || block.type === 'subagent-group') {
          hasGroup ||= block.type === 'subagent-group' && block.agents.length > 0
          draft.agents ??= pushAgents(draft)
          for (const entry of namedSubagents(block)) {
            if (!draft.agents.agentIds.includes(entry.id)) {
              draft.agents.agentIds.push(entry.id)
            }
          }
          if (options.view && !draft.agents.namedBy?.includes(item)) {
            ;(draft.agents.namedBy ??= []).push(item)
          }
        }
      }
      if (!root) {
        continue
      }
      const sourceBlocks = item.body.blocks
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
        const text = textOf(blocks)
        const streaming = item.body.state === 'running'
        if (text.trim() !== '' || streaming) {
          draft.turn.blocks.push({ type: 'prose', itemId: item.itemId, text, streaming })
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
            ...(completedAt === undefined
              ? {}
              : { durationMs: Math.max(0, completedAt - item.observedAt) })
          })
        }
      } else if (item.body.role === 'system' && textOf(blocks).trim() !== '') {
        draft.turn.blocks.push({
          type: 'status',
          item: blocks === sourceBlocks ? item : { ...item, body: { ...item.body, blocks } }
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
    if (isKind(item, 'plugin-workflow')) {
      const identity = `plugin-workflow:${item.body.instanceId}`
      if (!revise(identity, noCounter, item)) {
        const block = { type: 'plugin-workflow' as const, item }
        current(item).turn.blocks.push(block)
        track('plugin-workflow', identity, item, block)
      }
      continue
    }
    if (!root) {
      continue
    }

    if (isKind(item, 'tool-call')) {
      const key = item.body.callId
      const held = key === undefined ? undefined : calls.get(key)
      if (held) {
        if (supersedes(item, held.item, noCounter)) {
          held.list[held.list.indexOf(held.item)] = item
          held.item = item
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
        calls.set(key, { item, list: block.calls })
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
      if (
        isChatReviewPresentation(item.body.presentation) ||
        item.body.presentation === VERIFICATION_CHECKS_PRESENTATION
      ) {
        reviewBlocks.push({ draft: current(item), item })
        continue
      }
      current(item).turn.blocks.push(
        item.body.failure ? { type: 'error', item } : { type: 'status', item }
      )
    } else if (options.view?.unlisted(item)) {
      unlistedRows.push({ draft: held(item), item })
    }
  }

  for (const draft of drafts) {
    stackPeerCardsInFinishOrder(draft.turn.blocks)
  }
  markPausedOwnerConsults(peerCards, lastLeadSequence)
  const draftByTurnItem = closeTurnsFromRecords(turnRecords, draftByUserItem)
  const scoped = (item: AgentJournalRenderItem): Draft | undefined =>
    item.turnScope?.kind === 'turn' ? draftByTurnItem.get(item.turnScope.turnItemId) : undefined
  for (const { draft, item } of reviewBlocks) {
    ;(scoped(item) ?? draft).turn.blocks.push({ type: 'status', item })
  }
  for (const { draft, item } of unlistedRows) {
    const turn = (scoped(item) ?? draft)?.turn
    if (turn) {
      ;(turn.unlisted ??= []).push(item)
    }
  }
  return drafts.map(({ turn, switchesBefore }, index) => ({
    ...turn,
    blocks: foldMarkers(turn.blocks),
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

/** Adjacent activity blocks (a hidden row between two runs of calls) read as one folded run. */
export function foldMarkers(blocks: ChatBlock[]): ChatBlock[] {
  const folded: ChatBlock[] = []
  for (const block of blocks) {
    const last = folded.at(-1)
    if (block.type === 'activity' && last?.type === 'activity') {
      folded[folded.length - 1] = { type: 'activity', calls: [...last.calls, ...block.calls] }
    } else {
      folded.push(block)
    }
  }
  return folded
}
