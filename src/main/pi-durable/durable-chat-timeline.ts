import { isDeepStrictEqual } from 'node:util'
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
  `Practice agent with an approved AI model, ${model}. Its answers come from that model and its edits still only touch a file in its own session folder.`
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
const CUT_OFF_ANSWER =
  'The agent was stopped while it wrote an answer here. The whole answer follows.'
const NEW_CONVERSATION_NOTICE =
  'The agent cannot copy or rewind a saved session, so it started a new one from the messages above. Anything still running or waiting in the earlier one is not part of it.'

/**
 * Turns what the worker saved into journal rows. The worker repeats everything this host has not
 * acknowledged, so each row is named by the worker's own id and one the journal already has is
 * left alone. A tool that a dead worker left running stays as it ended and goes on in a new row. An
 * answer that was cut off gives way to the one that replaced it.
 */
export class PiDurableChatTimeline {
  private readonly identity: ReturnType<typeof createLegacyProviderTimelineIdentityScheme>
  private readonly chosen = new Map<string, string>()
  private readonly streamed = new Map<string, string>()
  /** A saved answer with less text than its row, until the next event says whether it was stopped. */
  private shortened: { base: string; text: string } | null = null
  private open: OpenRun | null = null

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
    if (event.kind !== 'run-ended' || event.reason !== 'aborted') {
      this.writeShortened()
    }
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

  private run(run: number, requests: string[]): void {
    if (this.open?.run !== run) {
      const key = this.key('run', run)
      const held = this.held(this.turnItemId(key))
      const shown = held !== null
      const wasStopped = held !== null && readAgentJournalTurn(held)?.outcome === 'cancellation'
      const turn = shown ? `${key}:${this.deps.generation}` : key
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
      this.deps.lane.apply([{ type: 'turn.open', turn: this.open.turn, at: Date.now() }])
    }
  }

  /** A worker can die with text it streamed but never saved, which the row still shows. */
  private answerEvent(
    base: string,
    { text, done }: Extract<PiDurableChatEvent, { kind: 'answer' }>
  ): void {
    const shown = this.chosen.has(base) ? null : this.held(this.rowItemId(base))
    const [block] = shown?.kind === 'message' ? shown.blocks : []
    if (done && block?.type === 'text' && block.text !== text && block.text.startsWith(text)) {
      this.shortened = { base, text }
      return
    }
    this.answer(base, text, done)
  }

  private writeShortened(): void {
    if (this.shortened) {
      const { base, text } = this.shortened
      this.shortened = null
      this.answer(base, text, true)
    }
  }

  private answer(base: string, text: string, done: boolean): void {
    const whole = { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
    const { item, earlier } = this.row(
      base,
      (held) =>
        done &&
        // The worker may have saved a few more words of a stopped answer than it had sent.
        (isDeepStrictEqual(held, whole) ||
          (this.open?.wasStopped === true && held.kind === 'message'))
    )
    if (done) {
      // Also when the whole one is saved already: its worker may have died before this.
      this.replaceCutOff(earlier)
    }
    if (!item) {
      return
    }
    this.openTurn()
    const before = this.streamed.get(item) ?? ''
    if (text.startsWith(before) && text.length > before.length) {
      this.streamed.set(item, text)
      this.deps.lane.apply([
        {
          type: 'text.delta',
          item: { id: item },
          channel: 'assistant',
          text: text.slice(before.length)
        }
      ])
    }
    if (done) {
      this.deps.lane.apply([{ type: 'text.close', item: { id: item }, text }])
    }
  }

  /** Text beside the answer that repeats it reads as said twice, so only a note stays. */
  private replaceCutOff(rows: readonly string[]): void {
    this.deps.lane.apply(
      rows
        .filter((row) => this.held(this.rowItemId(row))?.kind === 'message')
        .map((item) => ({
          type: 'item.close',
          item,
          body: { kind: 'status', text: CUT_OFF_ANSWER }
        }))
    )
  }

  private tool(event: Extract<PiDurableChatEvent, { kind: 'tool' }>): void {
    const base = this.key('tool', event.tool)
    const isRunning = event.state === 'running'
    const { item, earlier } = this.row(
      base,
      (held) => held.kind === 'tool-call' && held.state === event.state
    )
    if (!item) {
      return
    }
    // The arguments are in an earlier entry, which this child may not have been sent again.
    const [first = base] = earlier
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
    this.streamed.clear()
  }

  private status(item: string, body: ProviderTimelineItemBody, beforeWrite?: () => void): void {
    if (this.held(this.rowItemId(item)) === null) {
      beforeWrite?.()
      this.deps.lane.apply([{ type: 'item.close', item, body }])
    }
  }

  /**
   * The row to write `base` into, null when the journal already has it as `isSaved` says, and the
   * rows that workers before this one left for it. Counted, so every worker finds the same ones.
   */
  private row(
    base: string,
    isSaved: (held: AgentJournalItemBody) => boolean
  ): { item: string | null; earlier: string[] } {
    const known = this.chosen.get(base)
    const earlier: string[] = []
    for (let attempt = 1; ; attempt += 1) {
      const item = attempt === 1 ? base : `${base}:${attempt}`
      if (item === known) {
        return { item, earlier }
      }
      const held = this.held(this.rowItemId(item))
      if (!held) {
        this.chosen.set(base, item)
        return { item, earlier }
      }
      if (isSaved(held)) {
        return { item: null, earlier }
      }
      earlier.push(item)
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
