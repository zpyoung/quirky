import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../shared/agent-session-journal-types'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { AgentSessionCarriedPrompt } from '../../../shared/agent-session-segment'
import { estimateHandoffTokens } from '../../../shared/handoff-token-estimate'
import { nativeChatTaskListTool } from '../../../shared/native-chat-task-list'
import {
  NATIVE_CHAT_TOOL_ROW_VERB_COPY,
  nativeChatToolLineLabel
} from '../../../shared/native-chat-tool-line-label'
import { nativeChatJournalOrderTurnKeys } from '../../../shared/native-chat-turn-grouping'
import {
  nativeChatTurnMembership,
  structuredAgentTurnAnchors
} from '../../../shared/native-chat-turn-membership'
import type {
  NativeChatImageRefBlock,
  NativeChatRole,
  NativeChatToolCallBlock
} from '../../../shared/native-chat-types'

export type HarnessHandoffInput = {
  /** Journal order. Subagent rows are dropped here too, so a caller may pass the whole journal. */
  items: readonly AgentJournalRenderItem[]
  kind: 'full' | 'catch-up'
  /** Catch-up: the transcript starts after this item. */
  sinceItemId: string | null
  /** The transcript ends at this item, inclusive. */
  untilItemId: string | null
  /** Rows kept out of the transcript; the range can still start or end at one. */
  omittedItemIds?: ReadonlySet<string>
  budgetTokens: number
  pinned: {
    approvedPlan: string | null
    openTodos: string[]
    planDraft: string | null
    carriedPrompts: AgentSessionCarriedPrompt[]
    /** Unresolved Open markers, each as `<peer>: <text>`. */
    openPoints?: string[]
  }
  agentLabel: (agent: StructuredAgentId) => string
  attachmentPath: (block: NativeChatImageRefBlock) => string | null
  /** Where the caller will write `fullTranscript`; the omission marker names it. */
  transcriptPath: string
}

export type HarnessHandoff = {
  text: string
  fullTranscript: string
  turnsIncluded: number
  turnsTotal: number
  tokens: number
  trimmed: boolean
}

type TranscriptRow = {
  itemId: string
  role: NativeChatRole
  /** What the row says; a message can span several lines. */
  text: string
}

type TurnUnit = { rows: TranscriptRow[] }

type Transcript = {
  rows: TranscriptRow[]
  /** The journal's turn for each row by index, or undefined where it names none. */
  turnKeys: (string | undefined)[]
}

const UNLABELLED_SPEAKER = 'Assistant'
const LEADING_TURN_KEY = ''

/**
 * Renders the part of a chat the next agent needs to continue it: the pinned items first, then the
 * transcript as plain text. It never summarizes. Over budget it keeps the first user message and
 * the most recent whole turns, and points at the full transcript for the rest.
 */
export function buildHarnessHandoff(input: HarnessHandoffInput): HarnessHandoff {
  const pinned = renderPinnedSection(input)
  const transcript = transcriptRows(input)
  const turns = groupIntoTurns(transcript.rows, transcript.turnKeys)
  const compose = (transcriptLines: readonly string[]): string =>
    [pinned, transcriptLines.join('\n')].filter((part) => part.length > 0).join('\n\n')
  const turnLines = (selected: readonly TurnUnit[]): string[] =>
    selected.flatMap((turn) => turn.rows.map((row) => row.text))

  const fullTranscript = compose(turnLines(turns))
  const fullTokens = estimateHandoffTokens(fullTranscript)
  if (fullTokens <= input.budgetTokens) {
    return {
      text: fullTranscript,
      fullTranscript,
      turnsIncluded: turns.length,
      turnsTotal: turns.length,
      tokens: fullTokens,
      trimmed: false
    }
  }

  const firstTurnIndex = turns.findIndex((turn) => turn.rows.some((row) => row.role === 'user'))
  const firstRow = turns[firstTurnIndex]?.rows.find((row) => row.role === 'user')
  const anchorCount = firstRow ? 1 : 0
  const recentCandidates = turns.slice(firstTurnIndex + 1)
  const trimmedText = (recentCount: number): string => {
    const recent = recentCandidates.slice(recentCandidates.length - recentCount)
    const omitted = turns.length - anchorCount - recentCount
    const marker =
      omitted > 0
        ? `[${omitted} earlier turns omitted. Full transcript: ${input.transcriptPath}]`
        : `[rest of the first turn omitted. Full transcript: ${input.transcriptPath}]`
    return compose([...(firstRow ? [firstRow.text] : []), marker, ...turnLines(recent)])
  }

  let low = 0
  let high = recentCandidates.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (estimateHandoffTokens(trimmedText(middle)) <= input.budgetTokens) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  const text = trimmedText(low)
  return {
    text,
    fullTranscript,
    turnsIncluded: anchorCount + low,
    turnsTotal: turns.length,
    tokens: estimateHandoffTokens(text),
    trimmed: true
  }
}

function renderPinnedSection(input: HarnessHandoffInput): string {
  const { approvedPlan, openTodos, planDraft, carriedPrompts, openPoints = [] } = input.pinned
  const blocks: string[] = []
  if (approvedPlan !== null) {
    blocks.push(`Agreed plan (approved):\n${indent(approvedPlan)}`)
  }
  if (openTodos.length > 0) {
    blocks.push(`Open todos (agreed):\n${openTodos.map((todo) => `  - ${todo}`).join('\n')}`)
  }
  if (planDraft !== null) {
    blocks.push(`Plan draft (not yet approved):\n${indent(planDraft)}`)
  }
  for (const prompt of carriedPrompts) {
    const speaker = input.agentLabel(prompt.fromAgent)
    blocks.push(
      prompt.kind === 'approval'
        ? `Pending: ${speaker} was waiting for your OK to ${prompt.text}`
        : `Pending: ${speaker} asked you, and the question is still open: ${prompt.text}`
    )
  }
  if (openPoints.length > 0) {
    blocks.push(
      `Open points (unresolved):\n${openPoints.map((point) => `  - ${point}`).join('\n')}`
    )
  }
  return blocks.join('\n\n')
}

function indent(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.length > 0 ? `  ${line}` : line))
    .join('\n')
}

function transcriptRows(input: HarnessHandoffInput): Transcript {
  const everyRootItem = input.items.filter((item) => isRootAgentJournalItem(item))
  const rootItems = everyRootItem.filter((item) => !input.omittedItemIds?.has(item.itemId))
  const journalTurnKeys = nativeChatJournalOrderTurnKeys(
    rootItems,
    structuredAgentTurnAnchors(rootItems)
  )
  const speakers = speakerByItemId(rootItems, input.agentLabel)
  const rangeItems = handoffItemsInRange(everyRootItem, input)
  const editCounts = editCountsByTurn(rangeItems, journalTurnKeys)
  const testResults = testResultsByCallId(rangeItems)
  const lastEditOfPath = lastEditCallByTurnAndPath(rangeItems, journalTurnKeys, editCounts)

  const rows: TranscriptRow[] = []
  for (const item of rangeItems) {
    const body = item.body
    if (body.kind === 'message') {
      const row = messageRow(item.itemId, body, speakers.get(item.itemId), input.attachmentPath)
      if (row) {
        rows.push(row)
      }
    } else if (body.kind === 'tool-call') {
      const line = toolLine(item.itemId, body, {
        turnKey: journalTurnKeys.get(item.itemId),
        editCounts,
        testResults,
        lastEditOfPath
      })
      if (line) {
        rows.push({ itemId: item.itemId, role: 'tool', text: `  ${line}` })
      }
    } else if (body.kind === 'switch') {
      rows.push({
        itemId: item.itemId,
        role: 'system',
        text: `— switched ${input.agentLabel(body.fromAgent)} → ${input.agentLabel(body.toAgent)} —`
      })
    } else if (body.kind === 'fork' && body.asked && body.asked.length > 0) {
      const text = body.asked.map((asked) => `User: ${asked}`).join('\n')
      rows.push({ itemId: item.itemId, role: 'user', text })
    } else if (body.kind === 'peer-card' && body.reply !== null) {
      // attributed to the peer so the next agent never reads it as its own words
      rows.push({
        itemId: item.itemId,
        role: 'system',
        text: `${body.peer.name} (peer) replied: ${body.reply}`
      })
    }
  }
  const { turnKeys } = nativeChatTurnMembership(
    rows.map((row) => ({ id: row.itemId, role: row.role })),
    { items: rootItems, submissions: [] }
  )
  return { rows, turnKeys }
}

/** The root rows a handoff covers. `rootItems` still holds the omitted rows, because the range can
 *  start or end at one. */
export function handoffItemsInRange(
  rootItems: readonly AgentJournalRenderItem[],
  input: Pick<HarnessHandoffInput, 'kind' | 'sinceItemId' | 'untilItemId' | 'omittedItemIds'>
): readonly AgentJournalRenderItem[] {
  let start = 0
  if (input.kind === 'catch-up' && input.sinceItemId !== null) {
    const since = rootItems.findIndex((item) => item.itemId === input.sinceItemId)
    start = since === -1 ? 0 : since + 1
  }
  let end = rootItems.length
  if (input.untilItemId !== null) {
    const until = rootItems.findIndex((item) => item.itemId === input.untilItemId)
    end = until === -1 ? rootItems.length : until + 1
  }
  return rootItems.slice(start, end).filter((item) => !input.omittedItemIds?.has(item.itemId))
}

/** Who spoke each assistant row: the agent the chat was on at that point in the journal. */
function speakerByItemId(
  rootItems: readonly AgentJournalRenderItem[],
  agentLabel: (agent: StructuredAgentId) => string
): ReadonlyMap<string, string> {
  const firstSwitch = rootItems.find((item) => item.body.kind === 'switch')
  let speaker =
    firstSwitch?.body.kind === 'switch'
      ? agentLabel(firstSwitch.body.fromAgent)
      : UNLABELLED_SPEAKER
  const speakers = new Map<string, string>()
  for (const item of rootItems) {
    if (item.body.kind === 'switch') {
      speaker = agentLabel(item.body.toAgent)
    }
    speakers.set(item.itemId, speaker)
  }
  return speakers
}

function messageRow(
  itemId: string,
  body: AgentJournalMessageItem,
  assistantLabel: string | undefined,
  attachmentPath: HarnessHandoffInput['attachmentPath']
): TranscriptRow | null {
  if (body.role !== 'user' && body.role !== 'assistant') {
    return null
  }
  const parts: { kind: 'text' | 'image'; text: string }[] = []
  for (const block of body.blocks) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      parts.push({ kind: 'text', text: block.text })
    } else if (block.type === 'image-ref') {
      parts.push({ kind: 'image', text: `[image: ${attachmentPath(block) ?? 'unavailable'}]` })
    }
  }
  if (parts.length === 0) {
    return null
  }
  const speaker = body.role === 'user' ? 'User' : (assistantLabel ?? UNLABELLED_SPEAKER)
  const lines = parts.map((part, index) => {
    if (index === 0) {
      return `${speaker}: ${part.text}`
    }
    return part.kind === 'image' ? `  ${part.text}` : part.text
  })
  return { itemId, role: body.role, text: lines.join('\n') }
}

type ToolLineContext = {
  turnKey: string | undefined
  editCounts: ReadonlyMap<string, readonly EditCount[]>
  testResults: ReadonlyMap<string, TestCounts>
  lastEditOfPath: ReadonlyMap<string, string>
}

type EditCount = { path: string; added: number; removed: number }
type TestCounts = { passed: number; failed: number }

function toolLine(
  itemId: string,
  body: AgentJournalToolCallItem,
  context: ToolLineContext
): string | null {
  if (nativeChatTaskListTool(body.name) !== null) {
    return null
  }
  const label = nativeChatToolLineLabel(toolCallBlock(body))
  const verb = label.verb === null ? body.name : NATIVE_CHAT_TOOL_ROW_VERB_COPY[label.verb]
  const target = label.filePath ?? label.target
  let line = `[tool] ${verb}${target.length > 0 ? ` ${target}` : ''}`
  if (label.verb === 'edited' && label.filePath !== null) {
    const counts = editCountFor(itemId, label.filePath, context)
    if (counts) {
      line += ` (+${counts.added} -${counts.removed})`
    }
  }
  const tests = body.callId === undefined ? undefined : context.testResults.get(body.callId)
  if (tests) {
    line += `: ${tests.passed} passed${tests.failed > 0 ? `, ${tests.failed} failed` : ''}`
  }
  return line
}

function toolCallBlock(body: AgentJournalToolCallItem): NativeChatToolCallBlock {
  const { kind: _kind, output: _output, ...call } = body
  return { type: 'tool-call', ...call }
}

function pathsMatch(left: string, right: string): boolean {
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`)
}

function editKey(turnKey: string | undefined, path: string): string {
  return `${turnKey ?? LEADING_TURN_KEY}\u0000${path}`
}

function editCountFor(
  itemId: string,
  filePath: string,
  context: ToolLineContext
): EditCount | undefined {
  const counts = context.editCounts.get(context.turnKey ?? LEADING_TURN_KEY)
  const match = counts?.find((count) => pathsMatch(count.path, filePath))
  // a file edited twice in one turn has one total, so only its last edit line carries it
  return match && context.lastEditOfPath.get(editKey(context.turnKey, match.path)) === itemId
    ? match
    : undefined
}

function editCountsByTurn(
  rootItems: readonly AgentJournalRenderItem[],
  turnKeys: ReadonlyMap<string, string>
): ReadonlyMap<string, readonly EditCount[]> {
  const byTurn = new Map<string, EditCount[]>()
  for (const item of rootItems) {
    if (item.body.kind !== 'turn-changes') {
      continue
    }
    const key = turnKeys.get(item.itemId) ?? LEADING_TURN_KEY
    const counts = byTurn.get(key) ?? []
    for (const file of item.body.files) {
      if (file.added !== undefined || file.removed !== undefined) {
        counts.push({ path: file.path, added: file.added ?? 0, removed: file.removed ?? 0 })
      }
    }
    byTurn.set(key, counts)
  }
  return byTurn
}

/** The last edit call per (turn, file), keyed so `editCountFor` can ask whether a call is it. */
function lastEditCallByTurnAndPath(
  rootItems: readonly AgentJournalRenderItem[],
  turnKeys: ReadonlyMap<string, string>,
  counts: ReadonlyMap<string, readonly EditCount[]>
): ReadonlyMap<string, string> {
  const last = new Map<string, string>()
  for (const item of rootItems) {
    if (item.body.kind !== 'tool-call') {
      continue
    }
    const { verb, filePath } = nativeChatToolLineLabel(toolCallBlock(item.body))
    if (verb !== 'edited' || filePath === null) {
      continue
    }
    const turnKey = turnKeys.get(item.itemId)
    const match = counts
      .get(turnKey ?? LEADING_TURN_KEY)
      ?.find((count) => pathsMatch(count.path, filePath))
    if (match) {
      last.set(editKey(turnKey, match.path), item.itemId)
    }
  }
  return last
}

function testResultsByCallId(
  rootItems: readonly AgentJournalRenderItem[]
): ReadonlyMap<string, TestCounts> {
  const results = new Map<string, TestCounts>()
  for (const item of rootItems) {
    const body = item.body
    if (
      body.kind === 'test-result' &&
      body.state !== 'running' &&
      (body.passed !== undefined || body.failed !== undefined)
    ) {
      results.set(body.callId, { passed: body.passed ?? 0, failed: body.failed ?? 0 })
    }
  }
  return results
}

/**
 * Groups rows by the turn the journal says owns them, so a steer stays in the turn it was sent
 * into and trimming never splits a provider turn. A row the journal assigns to no turn joins the
 * one before it. Turns come in the order they first appear.
 */
function groupIntoTurns(
  rows: readonly TranscriptRow[],
  turnKeys: readonly (string | undefined)[]
): TurnUnit[] {
  const turns = new Map<string, TurnUnit>()
  let previousKey = LEADING_TURN_KEY
  for (const [index, row] of rows.entries()) {
    const key = turnKeys[index] ?? previousKey
    previousKey = key
    const turn = turns.get(key) ?? { rows: [] }
    turn.rows.push(row)
    turns.set(key, turn)
  }
  return [...turns.values()]
}
