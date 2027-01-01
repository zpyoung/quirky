import type { AgentJournalItemBody } from '../../shared/agent-session-journal-types'
import { interruptedAgentJournalToolCall } from '../../shared/agent-journal-tool-call-lifecycle'
import { agentJournalItemKey } from '../../shared/agent-session-journal-item-key'
import { agentSessionFailureFact, providerDiagnostic } from '../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session-failure-words'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import type { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  boundToolInput,
  JOURNAL_RUNNING_PREVIEW_LIMITS,
  journalToolPayload
} from '../native-chat/agent-session-journal/journal-payload-bounds'
import type { ProviderTimelineItemBody } from '../native-chat/agent-session-timeline/provider-timeline-event'
import { createLegacyProviderTimelineIdentityScheme } from '../native-chat/agent-session-timeline/provider-timeline-identity'
import type { ProviderTimelineSink } from '../native-chat/agent-session-timeline/provider-timeline-plan'
import { FORK_ITEM_IDENTITY } from '../runtime/rpc/methods/structured-agent-session-fork-seed'
import type { PiDurableChatEvent, PiDurableChatFrame } from './durable-worker-protocol'

type RunEnd = Extract<PiDurableChatEvent, { kind: 'run-ended' }>
type Answer = Extract<PiDurableChatEvent, { kind: 'answer' }>
type OpenRun = {
  run: number
  requests: string[]
  turn: string
  isOpen: boolean
  /** A person stopped it before this child had it. */
  wasStopped: boolean
}

/** Said once at the start of every chat, because nothing else in it looks unlike a real agent. */
export const PRACTICE_MODEL_NOTICE =
  'Practice agent. It calls no AI model: its answers are fixed text, and its edits only touch a file in its own session folder.'
const approvedModelNotice = (model: string): string =>
  `Practice agent with an approved AI model, ${model}. Its answers come from that model. Its practice edits touch only a file in its own session folder; workspace writes go through this computer and need your approval for each exact edit.`
/** What providers add to a model's name to say which snapshot of it answered. */
const SNAPSHOT_DATE = /^(?:[-@:]\d{4}-?\d{2}-?\d{2})?$/
/** With its zone, because the person who reads it may be far from the host. */
const WAIT_TIME = {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short'
} as const
const WHOLE_ANSWER_FOLLOWS = 'An answer was cut off here. The whole answer follows.'
const ANSWER_STARTED_AGAIN = 'An answer was cut off here, and the agent started it again.'
const NEW_CONVERSATION_NOTICE =
  'The agent cannot copy or rewind a saved session, so it started a new one from the messages above. Anything still running or waiting in the earlier one is not part of it.'

const answerBody = (text: string): ProviderTimelineItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})
const startsWith = (text: string | null, start: string | null): boolean =>
  text !== null && start !== null && text.startsWith(start)
const hasMore = (text: string | null, start: string | null): boolean =>
  text !== start && startsWith(text, start)

/**
 * Turns what the worker saved into journal rows. The worker repeats everything this host has not
 * acknowledged, so each row is named by the worker's own id and one the journal already has is
 * left alone. A tool that a dead worker left running stays as it ended and goes on in a new row. Each
 * attempt at an answer has a row, and one that was cut off gives way to the one that has all of it.
 */
export class PiDurableChatTimeline {
  private readonly identity: ReturnType<typeof createLegacyProviderTimelineIdentityScheme>
  private readonly chosen = new Map<string, string>()
  /** The row each answer is streamed into, until its attempt ends. */
  private readonly streaming = new Map<string, { item: string; text: string }>()
  /** What this worker wrote into the rows of its answers, which the journal may not have yet. */
  private readonly written = new Map<string, ProviderTimelineItemBody>()
  /** A saved answer with less text than its row, until the next event says whether it was stopped.
   *  Only a worker from before `cut` leaves that open. */
  private shortened: { base: string; text: string } | null = null
  private open: OpenRun | null = null
  /** The runs of an earlier child that went on in a turn of this one. */
  private readonly continued = new Set<number>()

  constructor(
    private readonly deps: {
      lane: JsonlRpcTimelineLane
      journal: ProviderTimelineSink['journalItems']
      agent: string
      agentName: () => string
      sessionId: string
      /** The worker counts its ids from one again in each conversation of the session. */
      conversation: string
      generation: string
      /** When the person sent a message this child took; undefined for one an earlier child took. */
      requestedAt: (request: string) => number | undefined
      /** Why a run that failed did, when the host knows better than the worker's own words. */
      modelFailure: () => string | null
      /** A run ended, and with it the cards its turn held. */
      onRunEnded: () => void
    }
  ) {
    this.identity = createLegacyProviderTimelineIdentityScheme(deps)
  }

  apply({ events, more }: PiDurableChatFrame): void {
    events.forEach((event) => this.event(event))
    if (!more) {
      this.writeShortened()
      this.openTurn()
    }
  }

  /** The turn that shows `run` in the chat. */
  turnIdOf(run: number): string {
    const turn = this.key('run', run)
    const value = this.continued.has(run) ? this.continuedTurn(turn) : turn
    return this.identity.turnId({
      namespace: this.deps.sessionId,
      key: { source: 'provider', value }
    })
  }

  private continuedTurn(turn: string): string {
    return `${turn}:${this.deps.generation}`
  }

  /** What a person has to know about a conversation this child has just started. */
  announceConversation(model: string | null): void {
    const isContinuation =
      this.held(this.rowItemId('practice-model')) !== null ||
      this.held(this.rowItemId('approved-model')) !== null ||
      this.held(agentJournalItemKey(FORK_ITEM_IDENTITY)) !== null
    if (isContinuation) {
      this.notice(`new-session:${this.deps.generation}`, NEW_CONVERSATION_NOTICE)
    } else {
      this.announceModel(model)
    }
  }

  /** Whether fixed text or an AI model answers, said the first time each does in this chat. */
  announceModel(model: string | null): void {
    if (model === null) {
      this.notice('practice-model', PRACTICE_MODEL_NOTICE)
    } else {
      this.notice('approved-model', approvedModelNotice(model))
    }
  }

  /** Which model answered, as the provider itself names it, said once for each. */
  noteModelUsed(id: string, destination: string, servedModel: string | null): void {
    const model = id.slice(id.indexOf('/') + 1)
    const isAsked =
      servedModel?.startsWith(model) === true && SNAPSHOT_DATE.test(servedModel.slice(model.length))
    this.status(`model-used:${id}:${destination}:${servedModel}`, {
      kind: 'status',
      text:
        servedModel === null
          ? `${destination} answered for ${id} without naming the model it used.`
          : isAsked
            ? `${destination} answered with ${servedModel}.`
            : `You chose ${id}, but ${destination} says it answered with ${servedModel}.`,
      ...(isAsked ? {} : { tone: 'warning' })
    })
  }

  /** Ends the turn for a worker that is about to rest: what it waits for is saved without it. */
  rest(until: number | undefined): void {
    if (this.open?.isOpen) {
      const when =
        until === undefined
          ? 'for something outside this chat'
          : `until ${new Date(until).toLocaleString(undefined, WAIT_TIME)}`
      this.interruptTools()
      this.status(`resting:${this.open.turn}:${this.deps.generation}`, {
        kind: 'status',
        text: `The agent is waiting ${when}, and then goes on by itself. Close this chat to keep it from going on.`
      })
      this.closeTurn('completed', 'success')
    }
  }

  /** The turn's end would call them failed, and the next worker shows each again as it goes on. */
  private interruptTools(): void {
    for (const item of this.chosen.values()) {
      const held = this.held(this.rowItemId(item))
      if (held?.kind === 'tool-call' && held.state === 'running') {
        const body = interruptedAgentJournalToolCall(held)
        this.deps.lane.apply([{ type: 'item.close', item, body }])
      }
    }
  }

  private notice(item: string, text: string): void {
    this.status(item, { kind: 'status', text, tone: 'warning' })
  }

  private event(event: PiDurableChatEvent): void {
    this.writeShortened(event.kind === 'run-ended' && event.reason === 'aborted')
    switch (event.kind) {
      case 'run':
        this.run(event.run, event.requests)
        return
      case 'answer':
        this.answerEvent(this.key('answer', event.answer), event)
        return
      case 'tool':
        this.tool(event)
        return
      case 'retry':
        this.openTurn()
        this.deps.lane.apply([
          {
            type: 'activity',
            text: agentSessionFailureWords(agentSessionFailureFact('providerRetrying'), {
              agentName: this.deps.agentName(),
              surface: 'row'
            }).text
          }
        ])
        return
      case 'run-ended':
        this.end(event)
        return
      case 'withdrawn':
        this.status(`withdrawn:${event.request}`, {
          kind: 'status',
          text: 'A message that was waiting its turn was taken back by Stop. It was not answered.'
        })
    }
  }

  /** A child task's latest state, visible even when no chat tab is open. */
  noteChild(child: string, state: string, detached: boolean): void {
    this.deps.lane.apply([
      {
        type: 'item.close',
        item: this.rowItemId(`child:${child}`),
        body: {
          kind: 'status',
          text: `Child task ${state}${detached ? ' (detached)' : ''}.`
        }
      }
    ])
  }

  /** A broker answer landed from Needs You: say so plainly beside the withdrawn card. */
  noteApproval(taskId: string, allow: boolean, actor: string | null): void {
    this.deps.lane.apply([
      {
        type: 'item.close',
        item: this.rowItemId(`approval:${taskId}`),
        body: {
          kind: 'status',
          text: `Owner ${allow ? 'approved' : 'rejected'} this edit via ${actor ?? 'Needs You'}.`
        }
      }
    ])
  }

  /** What the host's checks said about the answer being given, when they could not certify it. */
  noteVerification(text: string): void {
    this.deps.lane.apply([
      {
        type: 'item.close',
        item: this.rowItemId(`verification:${this.open?.turn ?? 'idle'}`),
        body: { kind: 'status', text, tone: 'warning' }
      }
    ])
  }

  private run(run: number, requests: string[]): void {
    if (this.open?.run !== run) {
      const key = this.key('run', run)
      const held = this.held(this.turnItemId(key))
      const shown = held !== null
      const wasStopped = held !== null && readAgentJournalTurn(held)?.outcome === 'cancellation'
      const turn = shown ? this.continuedTurn(key) : key
      this.open = { run, requests: [], turn, isOpen: false, wasStopped }
      this.accept(requests)
      if (!shown) {
        this.openTurn()
      }
      return
    }
    this.accept(requests)
  }

  private accept(requests: string[]): void {
    const { open } = this
    const added = requests.filter((request) => !open?.requests.includes(request))
    open?.requests.push(...added)
    this.deps.lane.apply(
      added.map((clientMessageId) => ({
        type: 'input.accepted',
        clientMessageId,
        requestedAt: this.deps.requestedAt(clientMessageId) ?? Date.now(),
        ...(open ? { join: { turn: open.turn } } : {})
      }))
    )
  }

  /** A repeated run gets a turn only once it has something new to show, or proves still at work. */
  private openTurn(): void {
    if (this.open && !this.open.isOpen) {
      this.open.isOpen = true
      if (this.open.turn !== this.key('run', this.open.run)) {
        this.continued.add(this.open.run)
      }
      this.deps.lane.apply([{ type: 'turn.open', turn: this.open.turn, at: Date.now() }])
    }
  }

  private answerEvent(base: string, { text, done, cut }: Answer): void {
    if (!done) {
      this.stream(base, text)
    } else if (cut || this.open?.wasStopped) {
      this.cutAnswer(base, text)
    } else if (
      !this.streaming.has(base) &&
      this.rows(base).rows.some((row) => hasMore(this.textOf(row), text))
    ) {
      this.shortened = { base, text }
    } else {
      this.wholeAnswer(base, text)
    }
  }

  private writeShortened(wasStopped = false): void {
    if (this.shortened) {
      const { base, text } = this.shortened
      this.shortened = null
      if (wasStopped) {
        this.cutAnswer(base, text)
      } else {
        this.wholeAnswer(base, text)
      }
    }
  }

  private stream(base: string, text: string): string {
    const { item, text: before } = this.streaming.get(base) ?? {
      item: this.rows(base).next,
      text: ''
    }
    this.openTurn()
    const added = hasMore(text, before) ? text.slice(before.length) : ''
    if (added) {
      this.deps.lane.apply([
        { type: 'text.delta', item: { id: item }, channel: 'assistant', text: added }
      ])
    }
    this.streaming.set(base, { item, text: added ? text : before })
    return item
  }

  /** Ends the attempt that wrote `text`, in the row it was streamed into or else in a new one. */
  private endAttempt(base: string, text: string): string {
    const item = this.stream(base, text)
    this.deps.lane.apply([{ type: 'text.close', item: { id: item }, text }])
    this.streaming.delete(base)
    this.written.set(item, answerBody(text))
    return item
  }

  private wholeAnswer(base: string, text: string): void {
    const saved = this.streaming.has(base)
      ? undefined
      : this.rows(base).rows.findLast((row) => this.textOf(row) === text)
    const whole = saved ?? this.endAttempt(base, text)
    // Also when it is saved already: its worker may have died before this.
    const others = this.rows(base).rows.filter((row) => row !== whole && this.textOf(row) !== null)
    this.replace(others, WHOLE_ANSWER_FOLLOWS)
  }

  /** As far as an attempt got. Another may follow, and until it has all of it this one stays. */
  private cutAnswer(base: string, text: string): void {
    const { rows } = this.rows(base)
    const isStreaming = this.streaming.has(base)
    if (!isStreaming && rows.some((row) => this.says(row, WHOLE_ANSWER_FOLLOWS))) {
      return
    }
    const shown = isStreaming
      ? undefined
      : rows.findLast((row) => {
          const held = this.textOf(row)
          return startsWith(held, text) || startsWith(text, held)
        })
    // A dead worker can have streamed more than it saved, or saved more than its host was sent.
    if (shown && hasMore(text, this.textOf(shown))) {
      this.write(shown, answerBody(text))
    }
    const kept = shown ?? this.endAttempt(base, text)
    const repeated = rows.filter(
      (row) => row !== kept && startsWith(this.textOf(kept), this.textOf(row))
    )
    this.replace(repeated, ANSWER_STARTED_AGAIN)
  }

  /** Text beside the answer that repeats it reads as said twice, so only a note stays. */
  private replace(rows: readonly string[], text: string): void {
    rows.forEach((row) => this.write(row, { kind: 'status', text }))
  }

  /** An update, because the row of an attempt that ended here takes no second close. */
  private write(item: string, body: ProviderTimelineItemBody): void {
    this.written.set(item, body)
    this.deps.lane.apply([{ type: 'item.update', item, body }])
  }

  private bodyOf(item: string): AgentJournalItemBody | null {
    return this.written.get(item) ?? this.held(this.rowItemId(item))
  }

  private textOf(item: string): string | null {
    const body = this.bodyOf(item)
    const [block] = body?.kind === 'message' ? body.blocks : []
    return block?.type === 'text' ? block.text : null
  }

  private says(item: string, text: string): boolean {
    const body = this.bodyOf(item)
    return body?.kind === 'status' && body.text === text
  }

  private tool(event: Extract<PiDurableChatEvent, { kind: 'tool' }>): void {
    const base = this.key('tool', event.tool)
    const isRunning = event.state === 'running'
    const { rows, next } = this.rows(base)
    const isSaved = rows.some((row) => {
      const held = this.held(this.rowItemId(row))
      return held?.kind === 'tool-call' && held.state === event.state
    })
    const known = this.chosen.get(base)
    if (known === undefined && isSaved) {
      return
    }
    const item = known ?? next
    this.chosen.set(base, item)
    // The arguments are in an earlier entry, which this child may not have been sent again.
    const [first = base] = rows
    const shown = this.held(this.rowItemId(first))
    const input = event.input ?? (shown?.kind === 'tool-call' ? shown.input : null)
    const body: ProviderTimelineItemBody = {
      kind: 'tool-call',
      name: event.name,
      callId: base,
      input: isRunning ? boundToolInput(input, JOURNAL_RUNNING_PREVIEW_LIMITS) : input,
      state: event.state,
      ...(event.output === undefined ? {} : { output: journalToolPayload(event.output, isRunning) })
    }
    this.openTurn()
    this.deps.lane.apply([{ type: isRunning ? 'item.open' : 'item.close', item, body }])
  }

  private end({ reason, detail }: RunEnd): void {
    const wasStopped = reason === 'aborted'
    if (this.open && reason !== null && !wasStopped) {
      const words = agentSessionFailureWords(
        agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(
            (reason === 'model_error' ? this.deps.modelFailure() : null) ??
              detail ??
              `The run ended without an answer: ${reason}`,
            'person'
          )
        }),
        { agentName: this.deps.agentName(), surface: 'row' }
      )
      this.status(
        this.key('error', this.open.run),
        { kind: 'status', tone: 'error', ...words },
        () => this.openTurn()
      )
    }
    this.closeTurn(
      wasStopped ? 'interrupted' : 'completed',
      wasStopped ? 'cancellation' : reason === null ? 'success' : 'failure'
    )
    this.deps.onRunEnded()
  }

  private closeTurn(
    state: 'interrupted' | 'completed',
    outcome: 'cancellation' | 'success' | 'failure'
  ): void {
    if (this.open?.isOpen) {
      // Only a person can settle an unproven edit, and not only during this turn.
      const requestsStayOpen = true
      this.deps.lane.apply([{ type: 'turn.end', at: Date.now(), state, outcome, requestsStayOpen }])
    }
    this.open = null
    this.shortened = null
    this.chosen.clear()
    this.streaming.clear()
    this.written.clear()
  }

  private status(item: string, body: ProviderTimelineItemBody, beforeWrite?: () => void): void {
    if (this.held(this.rowItemId(item)) === null) {
      beforeWrite?.()
      this.deps.lane.apply([{ type: 'item.close', item, body }])
    }
  }

  /** The rows there are for `base`, oldest first. Counted, so every worker finds the same ones. */
  private rows(base: string): { rows: string[]; next: string } {
    const rows: string[] = []
    for (let next = base; ; next = `${base}:${rows.length + 1}`) {
      if (!this.bodyOf(next)) {
        return { rows, next }
      }
      rows.push(next)
    }
  }

  private key(kind: string, id: number): string {
    return `${this.deps.conversation}:${kind}:${id}`
  }

  private held(itemId: string): AgentJournalItemBody | null {
    return this.deps.journal()?.itemBody(itemId) ?? null
  }

  private rowItemId(value: string): string {
    const address = { namespace: this.deps.sessionId, key: { source: 'provider', value } } as const
    return agentJournalItemKey(this.identity.item({ ...address, family: 'item', thread: null }))
  }

  private turnItemId(value: string): string {
    return agentJournalItemKey(
      this.identity.turn({ namespace: this.deps.sessionId, key: { source: 'provider', value } })
    )
  }
}
