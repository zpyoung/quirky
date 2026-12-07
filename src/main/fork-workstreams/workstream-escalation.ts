import { randomUUID } from 'node:crypto'
import type { AskAnswers, AskStatus } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import { isTerminalAskStatus } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type {
  AskQuestion,
  AskRegistryEvent,
  AskSpec
} from '../../shared/fork-ask-question-tool/ask-question-schema'
import {
  DECISION_REQUEST_ID_PREFIX,
  ESCALATION_REQUEST_ID_PREFIX,
  type DecisionFloor
} from '../../shared/fork-workstreams/workstream-decision-types'
import { liaisonRouting } from '../../shared/fork-workstreams/workstream-decision-rules'
import type {
  ActivityEntry,
  Workstream,
  WorkstreamDecisionRequestParams,
  WorkstreamDecisionResult,
  WorkstreamEscalateParams,
  WorkstreamEscalateResult,
  WorkstreamEscalationAnswerParams
} from '../../shared/fork-workstreams/workstream-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import type {
  AskOrigin,
  AskRegisterOptions,
  AskRegistry
} from '../fork-ask-question-tool/ask-registry'
import { findReplayedRequest } from './workstream-decision-records'
import {
  workstreamError,
  type WorkstreamCaller,
  type WorkstreamEscalationHandler
} from './workstream-escalation-port'
import type { EscalationWorkerLifecycle, WorkstreamSignal } from './workstream-supervisor'

export const ANSWER_QUESTION_ID = 'answer'

/** The slice of the ask registry an escalation lives in. */
export type EscalationAskRegistry = {
  register(
    spec: AskSpec,
    origin: AskOrigin,
    options: AskRegisterOptions
  ): Promise<{ askId: string }>
  answer(askId: string, answers: AskAnswers, skipped: string[]): { committed: boolean }
  cancel(askId: string, by: 'user' | 'agent' | 'interrupt'): { committed: boolean }
  onAskChanged(listener: (event: AskRegistryEvent) => void): () => void
  /** The stored outcome of an ask, or null when the registry has no record of it. */
  getAnswer(askId: string): Promise<{ status: AskStatus; answers?: AskAnswers } | null>
  /** Marks a restored ask as owned, so a newer ask on its pane does not replace it. */
  touch(askId: string): void
}

/** Adapts the ask registry to the slice escalations and decisions use; the registry is opened on first use. */
export function escalationAskRegistry(
  source: () => Pick<AskRegistry, 'register' | 'answer' | 'cancel' | 'onAskChanged' | 'waitChunk'>
): EscalationAskRegistry {
  return {
    register: (spec, origin, options) => source().register(spec, origin, options),
    answer: (askId, answers, skipped) => source().answer(askId, answers, skipped),
    cancel: (askId, by) => source().cancel(askId, by),
    onAskChanged: (listener) => source().onAskChanged(listener),
    // a zero-length wait is the registry's only way to mark a restored ask as picked up
    touch: (askId) => {
      source()
        .waitChunk(askId, 0, AbortSignal.abort())
        .catch(() => undefined)
    },
    getAnswer: async (askId) => {
      const envelope = await source().waitChunk(askId, 0, AbortSignal.abort())
      return 'answers' in envelope
        ? { status: envelope.status, answers: envelope.answers }
        : { status: envelope.status }
    }
  }
}

export type EscalationWorkstreams = {
  get(id: string): { workstream: Workstream }
  resolveId(id: string | undefined, caller: WorkstreamCaller): string
  assertWorkerMember(id: string, workerSessionId: string): Promise<unknown>
  appendActivity(id: string, entry: ActivityEntry): Promise<void>
}

export type EscalationNotice = {
  askId: string
  workstreamId: string
  floor: DecisionFloor | null
  title: string
  body: string
  worktreeId: string
  paneKey: string
}

export type WorkstreamEscalationDeps = {
  workstreams: EscalationWorkstreams
  registry: EscalationAskRegistry
  signal(workstreamId: string, signal: WorkstreamSignal): void
  /** Raises the `pending-ask` notification for a new escalation. */
  notify(notice: EscalationNotice): void
  /** Retires the notification of an escalation that is over, on every device. */
  dismissNotice(askId: string): void
  now(): number
  /** The decision ledger; set, it takes a worker's question while the liaison is running. */
  decisions?: {
    request(
      params: WorkstreamDecisionRequestParams,
      caller: WorkstreamCaller
    ): Promise<WorkstreamDecisionResult>
    /** Settles the worker's unfinished decisions as withdrawn. */
    withdrawForWorker(workerSessionId: string): Promise<void>
  }
}

type OpenEscalation = {
  askId: string
  workstreamId: string
  workerSessionId: string
  /** The worker's own id for the request, which a retry repeats; null for a request restored without one. */
  requestId: string | null
  /** Set before the ask is cancelled for a worker that moved on, so its settlement reads as the worker's. */
  settledBy: 'worker' | null
}

export function escalationRequestId(
  workstreamId: string,
  workerSessionId: string,
  requestId: string
): string {
  return [ESCALATION_REQUEST_ID_PREFIX, workstreamId, workerSessionId, requestId].join(':')
}

/** Reads a restored escalation's owners and the worker's request id back off the request id it was registered under. */
export function parseEscalationRequestId(
  requestId: string
): { workstreamId: string; workerSessionId: string; requestId: string | null } | null {
  const [prefix, workstreamId, workerSessionId, ...rest] = requestId.split(':')
  return prefix === ESCALATION_REQUEST_ID_PREFIX && workstreamId && workerSessionId
    ? { workstreamId, workerSessionId, requestId: rest.length > 0 ? rest.join(':') : null }
    : null
}

function orchestratorPaneKey(sessionId: string): string {
  return structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
}

function buildSpec(params: WorkstreamEscalateParams): AskSpec {
  const common = {
    id: ANSWER_QUESTION_ID,
    question: params.question,
    header: 'A worker needs you',
    required: true
  }
  const question: AskQuestion =
    params.options.length > 0
      ? {
          ...common,
          type: 'select',
          options: params.options.map((option) => ({
            value: option.id,
            label: option.label,
            ...(option.description ? { description: option.description } : {})
          }))
        }
      : { ...common, type: 'text', multiline: true }
  return { questions: [question] }
}

export function readAnswer(
  event: AskRegistryEvent
): { optionId?: string; text?: string; label: string } | null {
  return readStoredAnswer(event.result?.answers)
}

export function readStoredAnswer(
  answers: AskAnswers | undefined
): { optionId?: string; text?: string; label: string } | null {
  const answer = answers?.[ANSWER_QUESTION_ID]
  if (!answer || !('value' in answer) || typeof answer.value !== 'string') {
    return null
  }
  if ('source' in answer && answer.source === 'option') {
    return {
      optionId: answer.value,
      label: 'label' in answer && answer.label ? answer.label : answer.value
    }
  }
  return { text: answer.value, label: answer.value }
}

function settledWithoutAnswer(status: AskStatus): string {
  if (status === 'declined') {
    return 'You declined to answer'
  }
  return status === 'timed_out' ? 'The question timed out' : 'The question could no longer be shown'
}

/**
 * Escalations: a worker's question the orchestrator cannot settle, surfaced to the user as an ask
 * on the orchestrator's chat. One settlement path serves every surface: whoever resolves the ask,
 * the card, the flags and the wake all follow from its registry event.
 */
export class WorkstreamEscalations
  implements WorkstreamEscalationHandler, EscalationWorkerLifecycle
{
  private readonly open = new Map<string, OpenEscalation>()
  // a retry of a request still being routed joins it, so one request never publishes an ask on both routes
  private readonly routing = new Map<string, Promise<WorkstreamEscalateResult>>()
  private stopListening: (() => void) | null = null

  constructor(private readonly deps: WorkstreamEscalationDeps) {}

  start(restored: readonly { askId: string; requestId: string }[] = []): void {
    for (const row of restored) {
      if (row.requestId.startsWith(`${DECISION_REQUEST_ID_PREFIX}:`)) {
        continue
      }
      const owners = parseEscalationRequestId(row.requestId)
      if (owners) {
        this.open.set(row.askId, { askId: row.askId, ...owners, settledBy: null })
        this.deps.registry.touch(row.askId)
      }
    }
    this.stopListening ??= this.deps.registry.onAskChanged((event) => this.onAskChanged(event))
  }

  stop(): void {
    this.stopListening?.()
    this.stopListening = null
  }

  /** Worker sessions whose escalation is still waiting on the user, for the roll-up. */
  openWorkerSessionIds(workstreamId: string): string[] {
    return [...this.open.values()]
      .filter((entry) => entry.workstreamId === workstreamId)
      .map((entry) => entry.workerSessionId)
  }

  async escalate(
    params: WorkstreamEscalateParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamEscalateResult> {
    const { workstreams } = this.deps
    const workstreamId = workstreams.resolveId(params.workstreamId, caller)
    await workstreams.assertWorkerMember(workstreamId, params.workerSessionId)
    if (params.requestId === undefined) {
      return this.route(workstreamId, params, caller)
    }
    const flightKey = escalationRequestId(workstreamId, params.workerSessionId, params.requestId)
    const inFlight = this.routing.get(flightKey)
    if (inFlight) {
      return inFlight
    }
    const routed = this.route(workstreamId, params, caller).finally(() => {
      this.routing.delete(flightKey)
    })
    this.routing.set(flightKey, routed)
    return routed
  }

  private async route(
    workstreamId: string,
    params: WorkstreamEscalateParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamEscalateResult> {
    const { workstreams } = this.deps
    const { workstream } = workstreams.get(workstreamId)
    const orchestratorSession = workstream.orchestrator.agentSessionId
    if (!orchestratorSession) {
      throw workstreamError(
        'workstream_not_found',
        'This workstream has no orchestrator to ask through.'
      )
    }
    const asDecision: WorkstreamDecisionRequestParams = {
      id: workstreamId,
      question: params.question,
      options: params.options,
      workerSessionId: params.workerSessionId,
      ...(params.requestId === undefined ? {} : { requestId: params.requestId }),
      ...(params.floor === undefined ? {} : { floor: params.floor })
    }
    const earlier = this.filedAlready(workstream, asDecision)
    if (earlier !== null) {
      return { escalationId: earlier }
    }
    if (this.deps.decisions && liaisonRouting(workstream) === 'liaison') {
      const { decision } = await this.deps.decisions.request(asDecision, caller)
      return { escalationId: decision.id }
    }
    const paneKey = orchestratorPaneKey(orchestratorSession)
    const { askId } = await this.deps.registry.register(
      buildSpec(params),
      { paneKey, worktreeId: workstream.home.workspaceKey },
      {
        requestId: escalationRequestId(
          workstreamId,
          params.workerSessionId,
          params.requestId ?? randomUUID()
        )
      }
    )
    if (this.open.has(askId)) {
      return { escalationId: askId }
    }
    const filedMeanwhile = findReplayedRequest(workstreams.get(workstreamId).workstream, asDecision)
    if (filedMeanwhile) {
      this.deps.registry.cancel(askId, 'agent')
      return { escalationId: filedMeanwhile.id }
    }
    this.open.set(askId, {
      askId,
      workstreamId,
      workerSessionId: params.workerSessionId,
      requestId: params.requestId ?? null,
      settledBy: null
    })
    await this.record(
      workstreamId,
      'escalated',
      `Escalated to you: ${params.question}`,
      params.workerSessionId
    )
    this.deps.notify({
      askId,
      workstreamId,
      floor: params.floor ?? null,
      title: `${workstream.name}: a worker needs you`,
      body: params.question,
      worktreeId: workstream.home.workspaceKey,
      paneKey
    })
    return { escalationId: askId }
  }

  /** The id a worker's request already has as a ledger decision or an open escalation, so a retry across a liaison toggle files nothing twice. */
  private filedAlready(
    workstream: Workstream,
    params: WorkstreamDecisionRequestParams
  ): string | null {
    const decision = findReplayedRequest(workstream, params)
    if (decision) {
      return decision.id
    }
    const open = [...this.open.values()].find(
      (entry) =>
        entry.workstreamId === workstream.id &&
        entry.workerSessionId === params.workerSessionId &&
        params.requestId !== undefined &&
        entry.requestId === params.requestId
    )
    return open?.askId ?? null
  }

  async answer(params: WorkstreamEscalationAnswerParams): Promise<void> {
    const entry = this.open.get(params.escalationId)
    if (!entry) {
      throw new PublicRpcError(
        'not_found',
        'escalation_not_found',
        [],
        { escalationId: params.escalationId },
        'That escalation is no longer open.'
      )
    }
    const text = params.text?.trim()
    if (params.optionId === undefined && !text) {
      throw new PublicRpcError(
        'invalid_argument',
        'invalid_argument',
        [],
        undefined,
        'Answer with an option or some text.'
      )
    }
    const answers: AskAnswers = {
      [ANSWER_QUESTION_ID]:
        params.optionId !== undefined
          ? { value: params.optionId, source: 'option' }
          : { value: text ?? '', source: 'other' }
    }
    this.deps.registry.answer(entry.askId, answers, [])
  }

  workerResolved(sessionId: string): void {
    this.withdrawWorkerEscalations(sessionId)
  }

  workerEnded(sessionId: string): void {
    this.withdrawWorkerEscalations(sessionId)
  }

  // the cancel settles synchronously and drops the entry, which a Map iteration tolerates
  private withdrawWorkerEscalations(sessionId: string): void {
    for (const entry of this.open.values()) {
      if (entry.workerSessionId === sessionId && entry.settledBy === null) {
        entry.settledBy = 'worker'
        this.deps.registry.cancel(entry.askId, 'agent')
      }
    }
    this.deps.decisions?.withdrawForWorker(sessionId).catch((error: unknown) => {
      console.warn('[workstreams] could not withdraw decisions of a worker', sessionId, error)
    })
  }

  private onAskChanged(event: AskRegistryEvent): void {
    const entry = this.open.get(event.askId)
    if (!entry || !isTerminalAskStatus(event.status)) {
      return
    }
    this.open.delete(event.askId)
    this.deps.dismissNotice(event.askId)
    void this.settle(entry, event)
  }

  private async settle(entry: OpenEscalation, event: AskRegistryEvent): Promise<void> {
    const { workstreamId, workerSessionId, askId } = entry
    if (entry.settledBy === 'worker') {
      await this.record(
        workstreamId,
        'escalation-settled',
        'The worker resolved its own request',
        workerSessionId
      )
      this.deps.signal(workstreamId, {
        kind: 'escalation-settled',
        subject: askId,
        summary: `Worker ${workerSessionId} resolved its own request, so escalation ${askId} was withdrawn`,
        by: 'worker'
      })
      return
    }
    const answer =
      event.status === 'answered' || event.status === 'partial' ? readAnswer(event) : null
    if (!answer) {
      const summary = settledWithoutAnswer(event.status)
      await this.record(workstreamId, 'escalation-settled', summary, workerSessionId)
      this.deps.signal(workstreamId, {
        kind: 'escalation-settled',
        subject: askId,
        summary: `${summary} for worker ${workerSessionId}`,
        by: 'user'
      })
      return
    }
    await this.record(
      workstreamId,
      'escalation-settled',
      `You answered: ${answer.label}`,
      workerSessionId
    )
    this.deps.signal(workstreamId, {
      kind: 'escalation-settled',
      subject: askId,
      summary: `You answered worker ${workerSessionId}: ${answer.label}. Relay it to the worker.`,
      by: 'user',
      answer: {
        ...(answer.optionId === undefined ? {} : { optionId: answer.optionId }),
        ...(answer.text === undefined ? {} : { text: answer.text })
      }
    })
  }

  private async record(
    workstreamId: string,
    kind: ActivityEntry['kind'],
    summary: string,
    subject: string
  ): Promise<void> {
    try {
      await this.deps.workstreams.appendActivity(workstreamId, {
        at: new Date(this.deps.now()).toISOString(),
        kind,
        summary,
        subject
      })
    } catch (error) {
      console.warn('[workstreams] could not record escalation activity', workstreamId, error)
    }
  }
}
