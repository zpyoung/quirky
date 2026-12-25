// Mercury's session events as the journal rows Quirky's chat already renders. A replayed or
// reconciled event revises the row it made instead of adding another; each admission ends exactly
// once, however many times its completion is seen; and anything the stream can't account for, a
// gap, a new replay epoch or an overflow, stops the view until the session is resumed.

import type {
  AgentJournalResolution,
  AgentJournalTurnLifecycleState,
  AgentJournalTurnOutcome
} from '../../shared/agent-session-journal-types'
import { boundInlineText } from '../native-chat/agent-session-journal/journal-payload-bounds'
import {
  approvalBody,
  clarificationBody,
  completionEnding,
  integerField,
  MESSAGE_TEXT_LIMITS,
  messageRow,
  promptRow,
  readMercuryPrompt,
  receiptEnding,
  restoredPromptBody,
  statusRow,
  textField,
  toolRow,
  turnRow,
  type MercuryChatItem,
  type MercuryCursor,
  type MercuryOpenPrompt,
  type MercuryPromptBody,
  type MercuryReceipt
} from './mercury-chat-rows'
import type { MercuryEvent } from './mercury-native-connection'

export {
  readMercuryPrompt,
  readMercuryReceipt,
  type MercuryChatItem,
  type MercuryCursor,
  type MercuryOpenPrompt,
  type MercuryReceipt
} from './mercury-chat-rows'

const MAX_OPEN_TOOL_CALLS = 256
const MAX_TRACKED_ADMISSIONS = 512

export type MercuryResyncReason = 'gap' | 'epoch' | 'replay-gap' | 'overflow'

export type MercuryChatUpdate =
  | { kind: 'item'; item: MercuryChatItem }
  /** Exactly once per admission. */
  | {
      kind: 'turn-ended'
      admissionId: string
      state: AgentJournalTurnLifecycleState
      outcome?: AgentJournalTurnOutcome
    }
  /** The local view can't be trusted past this point until the session is resumed. */
  | { kind: 'resync'; reason: MercuryResyncReason }
  | { kind: 'prompt-opened'; prompt: MercuryOpenPrompt }
  | { kind: 'prompt-closed'; promptId: string }
  | { kind: 'policy'; report: unknown }

/** `seen`: this view has applied the segment from its start, so a later offset jump is a gap. */
type Segment = { text: string; units: number; truncated: boolean; done: boolean; seen: boolean }

type TurnState = { startedAt: number; segments: Map<number, Segment>; cancelRequested: boolean }

const UNKNOWN_OUTCOME_TEXT =
  "Mercury can't tell whether this turn finished, so its effects may already have happened. Check them first: your next message marks this turn as interrupted."

export class MercuryChatProjection {
  private cursor: MercuryCursor | null
  private readonly turns = new Map<string, TurnState>()
  private readonly ended = new Set<string>()
  private readonly tools = new Map<
    string,
    { turnId: string | null; name: string; input: unknown }
  >()
  private readonly prompts = new Map<
    string,
    { prompt: MercuryOpenPrompt; body: MercuryPromptBody }
  >()
  private suspended: MercuryResyncReason | null = null
  private ignored = 0
  private unsequenced = 0

  constructor(
    readonly sessionId: string,
    options: { cursor?: MercuryCursor | null; endedAdmissions?: Iterable<string> } = {},
    private readonly now: () => number = Date.now
  ) {
    this.cursor = options.cursor ?? null
    for (const admissionId of options.endedAdmissions ?? []) {
      this.ended.add(admissionId)
    }
  }

  get position(): MercuryCursor | null {
    return this.cursor
  }

  /** Why the view stopped applying events, until `restart` adopts a fresh snapshot. */
  get resyncRequired(): MercuryResyncReason | null {
    return this.suspended
  }

  /** Events the projection saw and has no row for: counted, never rendered or retained. */
  get ignoredEvents(): number {
    return this.ignored
  }

  openPrompts(): MercuryOpenPrompt[] {
    return [...this.prompts.values()].map((entry) => entry.prompt)
  }

  noteCancelRequested(admissionId: string): void {
    const turn = this.turns.get(admissionId)
    if (turn) {
      turn.cancelRequested = true
    }
  }

  /** Applies one live or replayed event; a duplicate yields nothing. */
  ingest(event: MercuryEvent): MercuryChatUpdate[] {
    if (event.sessionId !== this.sessionId) {
      return []
    }
    if (event.type === 'session.replay_gap') {
      return this.suspend('replay-gap')
    }
    if (this.suspended) {
      return []
    }
    if (event.seq !== null) {
      const cursor = this.cursor
      if (!event.replayEpoch || (cursor && cursor.replayEpoch !== event.replayEpoch)) {
        return this.suspend('epoch')
      }
      if (cursor && event.seq <= cursor.lastSequence) {
        return []
      }
      if (cursor && event.seq > cursor.lastSequence + 1) {
        return this.suspend('gap')
      }
      this.cursor = { lastSequence: event.seq, replayEpoch: event.replayEpoch }
    }
    return this.apply(event)
  }

  /** Adopts a snapshot cursor after a resume, with the prompts the owner says are still open. */
  restart(cursor: MercuryCursor, openPrompts: readonly MercuryOpenPrompt[]): MercuryChatUpdate[] {
    this.cursor = cursor
    this.suspended = null
    const live = new Set(openPrompts.map((prompt) => prompt.promptId))
    const updates = [...this.prompts.keys()]
      .filter((promptId) => !live.has(promptId))
      .flatMap((promptId) => this.closePrompt(promptId, 'cancelled'))
    for (const prompt of openPrompts) {
      if (!this.prompts.has(prompt.promptId)) {
        updates.push(...this.registerPrompt(prompt, restoredPromptBody(prompt)))
      }
    }
    return updates
  }

  /** The owner no longer holds this prompt, so it ends unanswered. */
  withdrawPrompt(promptId: string): MercuryChatUpdate[] {
    return this.closePrompt(promptId, 'cancelled')
  }

  /** Every open prompt ends unanswered: the owner that offered it is gone. */
  expirePrompts(): MercuryChatUpdate[] {
    return [...this.prompts.keys()].flatMap((promptId) => this.closePrompt(promptId, 'cancelled'))
  }

  /** Settles an admission from its durable receipt, for a completion the stream never showed. */
  applyReceipt(receipt: MercuryReceipt): MercuryChatUpdate[] {
    if (this.ended.has(receipt.admissionId)) {
      return []
    }
    if (receipt.status === 'unknown') {
      return [
        this.turnUpdate(receipt.admissionId, 'unverifiable'),
        item(
          statusRow(
            `mercury:${receipt.admissionId}:unknown`,
            receipt.admissionId,
            UNKNOWN_OUTCOME_TEXT,
            'warning'
          )
        )
      ]
    }
    if (receipt.status !== 'terminal') {
      return []
    }
    const turn = this.turns.get(receipt.admissionId)
    const shown = turn && [...turn.segments.values()].some((segment) => segment.done)
    const updates =
      receipt.resultText && !shown
        ? [
            item(
              messageRow(receipt.admissionId, finalSegment(turn), receipt.resultText, this.now())
            )
          ]
        : []
    const ending = receiptEnding(receipt, turn?.cancelRequested ?? false)
    return [...updates, ...this.endTurn(receipt.admissionId, ending.state, ending.outcome)]
  }

  private apply(event: MercuryEvent): MercuryChatUpdate[] {
    const { payload } = event
    const admissionId = event.admissionId ?? textField(payload, 'turn_id')
    switch (event.type) {
      case 'message.start':
        return admissionId ? this.startTurn(admissionId) : []
      case 'message.delta':
        return admissionId ? this.delta(admissionId, payload) : []
      case 'message.interim':
        return admissionId ? this.sealSegment(admissionId, payload) : []
      case 'message.correction':
        return admissionId ? this.correction(admissionId, payload) : []
      case 'message.complete':
        return admissionId ? this.complete(admissionId, payload) : []
      case 'tool.start':
        return this.toolStart(admissionId, payload)
      case 'tool.complete':
        return this.toolComplete(admissionId, payload)
      case 'approval.request':
      case 'clarify.request':
        return this.openPrompt(event, admissionId)
      case 'approval.settled':
      case 'clarify.settled':
        return this.settlePrompt(payload)
      case 'approval.cancelled':
        return (Array.isArray(payload.request_ids) ? payload.request_ids : [])
          .filter((id): id is string => typeof id === 'string')
          .flatMap((id) => this.closePrompt(id, 'cancelled'))
      case 'error':
      case 'message.warning': {
        const message = textField(payload, 'message')
        const tone = event.type === 'error' ? 'error' : 'warning'
        return message
          ? [item(statusRow(`mercury:${tone}:${this.eventKey(event)}`, admissionId, message, tone))]
          : []
      }
      case 'session.policy':
        return [{ kind: 'policy', report: payload }]
      case 'session.info':
        return []
      default:
        this.ignored += 1
        return []
    }
  }

  private startTurn(admissionId: string): MercuryChatUpdate[] {
    if (this.ended.has(admissionId) || this.turns.has(admissionId)) {
      return []
    }
    if (this.turns.size >= MAX_TRACKED_ADMISSIONS) {
      return this.suspend('overflow')
    }
    this.turns.set(admissionId, {
      startedAt: this.now(),
      segments: new Map(),
      cancelRequested: false
    })
    return [this.turnUpdate(admissionId, 'running')]
  }

  private delta(admissionId: string, payload: Record<string, unknown>): MercuryChatUpdate[] {
    const updates: MercuryChatUpdate[] = []
    const turn = this.turnFor(admissionId, updates)
    const text = textField(payload, 'text')
    const index = integerField(payload, 'segment') ?? 0
    const offset = integerField(payload, 'offset')
    if (!turn || text === null) {
      return updates
    }
    const segment = segmentOf(turn, index)
    if (segment.done) {
      return updates
    }
    if (!segment.seen && offset !== null) {
      // joined mid-segment, after a restart: the earlier text arrives with the completion
      segment.units = offset
    } else if (offset !== null && offset !== segment.units) {
      return offset < segment.units ? updates : [...updates, ...this.suspend('gap')]
    }
    segment.seen = true
    // offsets count UTF-16 code units, which is what a JS string's length is
    segment.units += text.length
    if (!segment.truncated) {
      segment.text += text
      if (Buffer.byteLength(segment.text, 'utf8') > MESSAGE_TEXT_LIMITS.inlineHeadBytes) {
        segment.text = boundInlineText(segment.text, MESSAGE_TEXT_LIMITS).text
        segment.truncated = true
      }
    }
    return [...updates, item(messageRow(admissionId, index, segment.text, null))]
  }

  private sealSegment(admissionId: string, payload: Record<string, unknown>): MercuryChatUpdate[] {
    const updates: MercuryChatUpdate[] = []
    const turn = this.turnFor(admissionId, updates)
    const index = integerField(payload, 'segment') ?? 0
    const segment = turn ? segmentOf(turn, index) : null
    if (!segment || segment.done) {
      return updates
    }
    segment.done = true
    const text = textField(payload, 'text') ?? segment.text
    return [...updates, item(messageRow(admissionId, index, text, this.now()))]
  }

  private correction(admissionId: string, payload: Record<string, unknown>): MercuryChatUpdate[] {
    const text = textField(payload, 'text')
    const index = integerField(payload, 'segment') ?? 0
    const updates: MercuryChatUpdate[] = []
    const turn = this.turnFor(admissionId, updates)
    if (!turn || text === null) {
      return updates
    }
    segmentOf(turn, index).done = true
    const row = statusRow(`mercury:${admissionId}:correction:${index}`, admissionId, text, 'info')
    return [...updates, item(row)]
  }

  private complete(admissionId: string, payload: Record<string, unknown>): MercuryChatUpdate[] {
    if (this.ended.has(admissionId)) {
      return []
    }
    const updates: MercuryChatUpdate[] = []
    const turn = this.turnFor(admissionId, updates)
    const text = textField(payload, 'text')
    if (text !== null) {
      const index = finalSegment(turn)
      if (turn) {
        segmentOf(turn, index).done = true
      }
      updates.push(item(messageRow(admissionId, index, text, this.now())))
    }
    const error = textField(payload, 'error')
    if (error) {
      updates.push(item(statusRow(`mercury:${admissionId}:failure`, admissionId, error, 'error')))
    }
    const ending = completionEnding(textField(payload, 'status'), turn?.cancelRequested ?? false)
    return [...updates, ...this.endTurn(admissionId, ending.state, ending.outcome)]
  }

  private toolStart(
    admissionId: string | null,
    payload: Record<string, unknown>
  ): MercuryChatUpdate[] {
    const toolId = textField(payload, 'tool_id')
    const name = textField(payload, 'name')
    if (!toolId || !name || this.tools.has(toolId)) {
      return []
    }
    if (this.tools.size >= MAX_OPEN_TOOL_CALLS) {
      return this.suspend('overflow')
    }
    const call = { turnId: admissionId, name, input: payload.args ?? null }
    this.tools.set(toolId, call)
    return [item(toolRow(toolId, admissionId, call, null))]
  }

  private toolComplete(
    admissionId: string | null,
    payload: Record<string, unknown>
  ): MercuryChatUpdate[] {
    const toolId = textField(payload, 'tool_id')
    if (!toolId) {
      return []
    }
    const started = this.tools.get(toolId)
    this.tools.delete(toolId)
    const call = {
      name: textField(payload, 'name') ?? started?.name ?? 'tool',
      input: started?.input ?? null
    }
    const result = textField(payload, 'result_text') ?? JSON.stringify(payload.result ?? null)
    return [item(toolRow(toolId, started?.turnId ?? admissionId, call, result))]
  }

  private openPrompt(event: MercuryEvent, admissionId: string | null): MercuryChatUpdate[] {
    const kind = event.type === 'approval.request' ? 'approval' : 'clarification'
    const prompt = readMercuryPrompt(
      { ...event.payload, kind },
      admissionId,
      event.executionGeneration
    )
    if (!prompt || this.prompts.has(prompt.promptId)) {
      return []
    }
    const body =
      kind === 'approval'
        ? approvalBody(prompt, event.payload)
        : clarificationBody(prompt, event.payload)
    return this.registerPrompt(prompt, body)
  }

  private registerPrompt(prompt: MercuryOpenPrompt, body: MercuryPromptBody): MercuryChatUpdate[] {
    this.prompts.set(prompt.promptId, { prompt, body })
    return [item(promptRow(prompt, body)), { kind: 'prompt-opened', prompt }]
  }

  private settlePrompt(payload: Record<string, unknown>): MercuryChatUpdate[] {
    const promptId = textField(payload, 'prompt_id') ?? textField(payload, 'request_id')
    if (!promptId) {
      return []
    }
    const resolved = textField(payload, 'status') === 'resolved'
    return this.closePrompt(promptId, resolved ? 'resolved' : 'cancelled')
  }

  private closePrompt(promptId: string, state: 'resolved' | 'cancelled'): MercuryChatUpdate[] {
    const entry = this.prompts.get(promptId)
    if (!entry) {
      return []
    }
    this.prompts.delete(promptId)
    const resolution: AgentJournalResolution = {
      state,
      selectedOptionId: null,
      resolvedBy: null,
      resolvedAt: this.now()
    }
    return [
      { kind: 'prompt-closed', promptId },
      item(promptRow(entry.prompt, entry.body, resolution))
    ]
  }

  private endTurn(
    admissionId: string,
    state: AgentJournalTurnLifecycleState,
    outcome: AgentJournalTurnOutcome | undefined
  ): MercuryChatUpdate[] {
    if (this.ended.has(admissionId)) {
      return []
    }
    this.ended.add(admissionId)
    if (this.ended.size > MAX_TRACKED_ADMISSIONS * 4) {
      const oldest = this.ended.values().next().value
      if (oldest !== undefined) {
        this.ended.delete(oldest)
      }
    }
    const closed = [...this.prompts.values()]
      .filter((entry) => entry.prompt.admissionId === admissionId)
      .flatMap((entry) => this.closePrompt(entry.prompt.promptId, 'cancelled'))
    const update = this.turnUpdate(admissionId, state, outcome)
    this.turns.delete(admissionId)
    return [
      ...closed,
      update,
      { kind: 'turn-ended', admissionId, state, ...(outcome ? { outcome } : {}) }
    ]
  }

  /** The turn an event belongs to, opened here when its start was never seen. */
  private turnFor(admissionId: string, opened: MercuryChatUpdate[]): TurnState | null {
    if (this.ended.has(admissionId)) {
      return null
    }
    if (!this.turns.has(admissionId)) {
      opened.push(...this.startTurn(admissionId))
    }
    return this.turns.get(admissionId) ?? null
  }

  private turnUpdate(
    admissionId: string,
    state: AgentJournalTurnLifecycleState,
    outcome?: AgentJournalTurnOutcome
  ): MercuryChatUpdate {
    const startedAt = this.turns.get(admissionId)?.startedAt
    return item(
      turnRow(
        admissionId,
        state,
        { now: this.now(), ...(startedAt === undefined ? {} : { startedAt }) },
        outcome
      )
    )
  }

  private eventKey(event: MercuryEvent): string {
    return event.seq === null
      ? `unsequenced:${(this.unsequenced += 1)}`
      : `${event.replayEpoch}:${event.seq}`
  }

  private suspend(reason: MercuryResyncReason): MercuryChatUpdate[] {
    if (this.suspended) {
      return []
    }
    this.suspended = reason
    return [{ kind: 'resync', reason }]
  }
}

function item(row: MercuryChatItem): MercuryChatUpdate {
  return { kind: 'item', item: row }
}

function segmentOf(turn: TurnState, index: number): Segment {
  let segment = turn.segments.get(index)
  if (!segment) {
    segment = { text: '', units: 0, truncated: false, done: false, seen: false }
    turn.segments.set(index, segment)
  }
  return segment
}

function finalSegment(turn: TurnState | null | undefined): number {
  return turn && turn.segments.size > 0 ? Math.max(...turn.segments.keys()) : 0
}
