import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalToolCallState
} from '../../../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../../shared/agent-session-turn-record'
import type { ChatViewItem, ChatViewTool } from '../../../../packages/plugin-sdk/chat-view'

type ListedKind = Exclude<AgentJournalItemBody['kind'], 'agent-data'>

/** Every journal kind this build knows; a row of any other kind draws as a labelled row. */
const KNOWN_KINDS: Record<ListedKind, true> = {
  message: true,
  'tool-call': true,
  diff: true,
  approval: true,
  question: true,
  status: true,
  turn: true,
  plan: true,
  'turn-changes': true,
  mode: true,
  fork: true,
  visual: true,
  'test-result': true,
  'plugin-workflow': true,
  'peer-card': true,
  'debate-round': true,
  'open-point': true,
  mention: true,
  'skill-use': true,
  switch: true
}

const TOOL_STATES: Record<AgentJournalToolCallState, ChatViewTool['state']> = {
  running: 'running',
  completed: 'done',
  failed: 'failed'
}

const projected = new WeakMap<AgentJournalRenderItem, ChatViewItem>()
const sources = new WeakMap<ChatViewItem, AgentJournalRenderItem>()

export function isKnownJournalKind(kind: string): boolean {
  return Object.hasOwn(KNOWN_KINDS, kind)
}

/** A row from a newer host: the built-in turns draw nothing for it, and a view's label it. */
export function isUnlistedJournalRow({ body }: AgentJournalRenderItem): boolean {
  return body.kind !== 'agent-data' && !isKnownJournalKind(body.kind)
}

/** The journal row an item was made from; none for an item a view built or copied. */
export function chatViewItemSource(item: ChatViewItem): AgentJournalRenderItem | undefined {
  return sources.get(item)
}

function textField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function blockText(blocks: unknown): string {
  return Array.isArray(blocks)
    ? blocks
        .flatMap((block) => (block?.type === 'text' ? [textField(block.text)] : []))
        .join('\n\n')
    : ''
}

function itemFields(body: AgentJournalItemBody): Omit<ChatViewItem, 'id' | 'at' | 'turnId'> {
  const turn = readAgentJournalTurn(body)
  if (turn) {
    return {
      kind: 'turn',
      ...(turn.startedBy === 'agent' ? { startedByAgent: true as const } : {})
    }
  }
  if (body.kind === 'message') {
    const text = blockText(body.blocks)
    if (body.role === 'user' || body.role === 'assistant') {
      return { kind: 'message', role: body.role, text }
    }
    return { kind: body.role === 'reasoning' ? 'reasoning' : 'status', text }
  }
  if (body.kind === 'tool-call') {
    return {
      kind: 'tool',
      tool: {
        callId: body.callId ?? '',
        name: body.name,
        state: TOOL_STATES[body.state] ?? 'done',
        input: body.input,
        ...(body.output ? { output: body.output.head } : {})
      }
    }
  }
  if (body.kind === 'diff') {
    const { head, truncated } = body.patch
    return { kind: 'diff', diff: { path: body.path, patch: head, truncated } }
  }
  if (body.kind === 'approval') {
    return { kind: 'request', text: body.displayName ?? body.title }
  }
  if (body.kind === 'question') {
    return { kind: 'request', text: body.question }
  }
  const text = 'text' in body ? textField(body.text) : ''
  return { kind: body.kind, ...(text ? { text } : {}) }
}

function chatViewItem(row: AgentJournalRenderItem, turnId: string | undefined): ChatViewItem {
  const held = projected.get(row)
  if (held && held.turnId === turnId) {
    return held
  }
  const fields = itemFields(row.body)
  if (fields.tool && !fields.tool.callId) {
    fields.tool.callId = row.itemId
  }
  if (fields.diff && row.shortened) {
    fields.diff.truncated = true
  }
  const item: ChatViewItem = {
    id: row.itemId,
    at: row.observedAt,
    ...(turnId === undefined ? {} : { turnId }),
    ...fields
  }
  projected.set(row, item)
  sources.set(item, row)
  return item
}

/**
 * The chat's own journal rows as items, oldest first, leaving out agent data and what a subagent
 * produced. A row that has not changed keeps its item object.
 */
export function chatViewItems(rows: readonly AgentJournalRenderItem[]): ChatViewItem[] {
  const turnIds = new Map<string, string>()
  return rows.flatMap((row) => {
    if (row.body.kind === 'agent-data' || !isRootAgentJournalItem(row)) {
      return []
    }
    const record = readAgentJournalTurn(row.body)
    if (record) {
      turnIds.set(row.itemId, record.turnId)
    }
    const scope = row.turnScope
    const turnId =
      record?.turnId ?? (scope?.kind === 'turn' ? turnIds.get(scope.turnItemId) : undefined)
    return [chatViewItem(row, turnId)]
  })
}
