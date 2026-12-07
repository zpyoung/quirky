import { randomUUID } from 'node:crypto'
import { isTerminalAskStatus } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskRegistryEvent } from '../../shared/fork-ask-question-tool/ask-question-schema'
import { stageDecisionFloor } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  Decision,
  DecisionFloor,
  DecisionSettlement,
  LiaisonSignal,
  LiaisonSignalKind
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { StageDecisionMeta } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  ActivityKind,
  Workstream,
  WorkstreamDecisionAnswerParams,
  WorkstreamDecisionListParams,
  WorkstreamDecisionListResult,
  WorkstreamDecisionPassParams,
  WorkstreamDecisionReopenParams,
  WorkstreamDecisionRequestParams,
  WorkstreamDecisionResult,
  WorkstreamDecisionSettleParams,
  WorkstreamRuleAddParams,
  WorkstreamRuleAddResult,
  WorkstreamRuleRemoveParams
} from '../../shared/fork-workstreams/workstream-types'
import {
  DecisionAsks,
  decisionRequestId,
  routingTarget,
  type DecisionAskDeps,
  type DecisionNotice,
  type DecisionTarget
} from './workstream-decision-asks'
import {
  decisionSignal,
  enforceDecisionCap,
  findReplayedRequest,
  findDecision,
  newDecision,
  oneLine,
  presentedOptions,
  presentedQuestion,
  readChoice,
  reopenDecision,
  requireState,
  ruleSignal,
  settleByLiaison,
  settlementMatches,
  settlementOf,
  userAnswerOf,
  type UserAnswer
} from './workstream-decision-records'
import {
  addStandingRule,
  removeStandingRule,
  WorkerDecisionWithdrawals,
  type RuleEditHost
} from './workstream-decision-ledger-edits'
import { readAnswer } from './workstream-escalation'
import { workstreamError, type WorkstreamCaller } from './workstream-escalation-port'

type DecisionRole = 'user' | 'orchestrator' | 'liaison' | 'agent'

export type { DecisionNotice, DecisionTarget }
export { decisionRequestId }

export type WorkstreamPipelineDecisionParams = WorkstreamDecisionRequestParams & {
  stage: StageDecisionMeta
  skipBatchWindow?: boolean
  workerSessionId?: string
}

export type WorkstreamStageHooks<TEffect = unknown> = {
  onSettled(draft: Workstream, decision: Decision, choice: UserAnswer, at: string): TEffect[]
  onReopened(
    draft: Workstream,
    decision: Decision,
    previous: DecisionSettlement,
    corrected: UserAnswer,
    at: string
  ): TEffect[]
  runEffects(workstreamId: string, effects: TEffect[]): Promise<void>
}

type StageHookRunner = {
  onSettled(
    workstreamId: string,
    draft: Workstream,
    decision: Decision,
    choice: UserAnswer,
    at: string
  ): (() => Promise<void>) | null
  onReopened(
    workstreamId: string,
    draft: Workstream,
    decision: Decision,
    previous: DecisionSettlement,
    corrected: UserAnswer,
    at: string
  ): (() => Promise<void>) | null
}

function bindStageHooks<TEffect>(hooks: WorkstreamStageHooks<TEffect>): StageHookRunner {
  return {
    onSettled: (workstreamId, draft, decision, choice, at) => {
      const effects = hooks.onSettled(draft, decision, choice, at)
      return effects.length > 0 ? () => hooks.runEffects(workstreamId, effects) : null
    },
    onReopened: (workstreamId, draft, decision, previous, corrected, at) => {
      const effects = hooks.onReopened(draft, decision, previous, corrected, at)
      return effects.length > 0 ? () => hooks.runEffects(workstreamId, effects) : null
    }
  }
}

function findUnsettledStageDecision(
  workstream: Workstream,
  stage: StageDecisionMeta
): Decision | null {
  return (
    (workstream.decisions ?? []).find(
      (decision) =>
        decision.state !== 'settled' &&
        decision.stage !== null &&
        decision.stage !== undefined &&
        decision.stage.pipelineRunId === stage.pipelineRunId &&
        decision.stage.stageId === stage.stageId &&
        decision.stage.kind === stage.kind &&
        decision.stage.round === stage.round &&
        decision.stage.sessionId === stage.sessionId
    ) ?? null
  )
}

function resolvePipelineFloor(
  workstream: Workstream,
  params: WorkstreamPipelineDecisionParams
): DecisionFloor | null {
  const stage = workstream.pipelineRun?.definition.stages.find(
    (candidate) => candidate.id === params.stage.stageId
  )
  const derivedFloor = stage ? stageDecisionFloor(stage, params.stage) : null
  if (derivedFloor === 'required-stage') {
    return 'required-stage'
  }
  return params.floor ?? derivedFloor
}

export type WorkstreamDecisionsDeps<TEffect = unknown> = Omit<DecisionAskDeps, 'workstreams'> & {
  workstreams: DecisionAskDeps['workstreams'] & {
    resolveId(id: string | undefined, caller: WorkstreamCaller): string
  }
  signal(workstreamId: string, target: DecisionTarget, s: LiaisonSignal): void
  /** `agent` is any verified agent session that runs neither role here; only a caller with no agent session is the user. */
  roleOf(workstreamId: string, caller: WorkstreamCaller): DecisionRole
  stageHooks?: WorkstreamStageHooks<TEffect>
}

/**
 * The decision ledger: questions the orchestrator cannot settle, routed through the liaison when it
 * runs and to the user otherwise. Every user answer settles through the ask registry's event, so
 * the dashboard, mobile and chat cards share one path.
 */
export class WorkstreamDecisions<TEffect = unknown> {
  private readonly asks: DecisionAsks
  private readonly settling = new Map<string, Promise<void>>()
  private readonly withdrawals: WorkerDecisionWithdrawals
  private stopListening: (() => void) | null = null
  private stageRunner: StageHookRunner | null

  constructor(private readonly deps: WorkstreamDecisionsDeps<TEffect>) {
    this.asks = new DecisionAsks(deps, (workstreamId, decisionId, answer, expectedAskId) =>
      this.settleFromUser(workstreamId, decisionId, answer, expectedAskId)
    )
    this.withdrawals = new WorkerDecisionWithdrawals(deps, this.asks)
    this.stageRunner = deps.stageHooks ? bindStageHooks(deps.stageHooks) : null
  }

  setStageHooks<TNext>(hooks: WorkstreamStageHooks<TNext> | null): void {
    this.stageRunner = hooks ? bindStageHooks(hooks) : null
  }

  /**
   * Listens at once; resolves after asks that ended while nobody listened are settled and decisions
   * a liaison transition left half moved are routed to where they belong now. A restored ask that
   * no decision holds is cancelled.
   */
  async start(restored: readonly { askId: string; requestId: string }[] = []): Promise<void> {
    for (const row of restored) {
      this.asks.adopt(row.askId, row.requestId)
    }
    this.stopListening ??= this.deps.registry.onAskChanged((event) => this.onAskChanged(event))
    await this.asks.reconcileEnded()
    await this.asks.reconcileRouting((workstream) => this.withdrawals.watchUnfinished(workstream))
  }

  stop(): void {
    this.stopListening?.()
    this.stopListening = null
    this.asks.stop()
  }

  /** Files a decision; a worker's own withdrawal waits for the filing, so a worker that ended meanwhile is not asked about. */
  request(
    params: WorkstreamDecisionRequestParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamDecisionResult> {
    const filing = this.file(params, caller)
    this.withdrawals.hold(params.workerSessionId, filing)
    return filing
  }
  /** Host-internal filing entry for pipeline stage decisions; skips role checks and dedupes unsettled stage decisions. */
  fileForPipeline(
    workstreamId: string,
    params: WorkstreamPipelineDecisionParams
  ): Promise<WorkstreamDecisionResult> {
    const filing = this.commitPipelineFile(workstreamId, params)
    this.withdrawals.hold(params.workerSessionId, filing)
    return filing
  }

  private async commitPipelineFile(
    workstreamId: string,
    params: WorkstreamPipelineDecisionParams
  ): Promise<WorkstreamDecisionResult> {
    const requestParams: WorkstreamPipelineDecisionParams & { requestId: string } = {
      ...params,
      requestId: `pipeline:${randomUUID()}`
    }
    for (;;) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const existing = findUnsettledStageDecision(workstream, params.stage)
      if (existing) {
        return { decision: existing }
      }
      const floor = resolvePipelineFloor(workstream, params)
      const target = routingTarget(workstream)
      const decisionId = `dec_${randomUUID()}`
      const toLiaison = target === 'liaison' && floor === null
      const ask = toLiaison
        ? null
        : await this.asks.register(workstream, decisionId, target, requestParams)
      const batchId =
        ask && target === 'liaison' && !params.skipBatchWindow
          ? this.asks.joinBatch(workstreamId)
          : null
      const createdAt = new Date(this.deps.now()).toISOString()
      const outcome: { existingId: string | null; rerouted: boolean } = {
        existingId: null,
        rerouted: false
      }
      const updated = await this.commitAsked(workstreamId, ask?.askId ?? null, (draft) => {
        const earlier = findUnsettledStageDecision(draft, params.stage)
        if (earlier) {
          outcome.existingId = earlier.id
          return
        }
        const commitFloor = resolvePipelineFloor(draft, params)
        if (
          this.asks.seatChanged(draft, target, ask) ||
          (target === 'liaison' && (commitFloor === null) !== toLiaison)
        ) {
          outcome.rerouted = true
          return
        }
        const decision = newDecision(draft, requestParams, {
          decisionId,
          floor: commitFloor,
          toLiaison,
          askId: ask?.askId ?? null,
          batchId,
          createdAt,
          sourceKind: 'pipeline'
        })
        draft.decisions = [...(draft.decisions ?? []), decision]
        const summary = `Decision ${decision.number} requested: ${oneLine(decision.question)}`
        this.pushActivity(draft, 'decision-requested', summary, decision.id)
        enforceDecisionCap(draft)
      })
      if (outcome.rerouted) {
        this.asks.discardUnlessRecorded(workstreamId, ask?.askId ?? null)
        continue
      }
      if (outcome.existingId !== null) {
        this.asks.discardUnlessRecorded(workstreamId, ask?.askId ?? null)
        return { decision: findDecision(updated, outcome.existingId) }
      }
      const decision = findDecision(updated, decisionId)
      if (toLiaison) {
        if (updated.liaison?.state === 'running') {
          this.signalRequested(workstreamId, decision)
        }
      } else if (ask) {
        await this.asks.announce(
          updated,
          decision,
          ask,
          params.skipBatchWindow ? 'orchestrator' : target
        )
      }
      return { decision }
    }
  }

  /** Routing is read again inside the commit; a filing prepared for a route the liaison has left starts over on the new one. */
  private async file(
    params: WorkstreamDecisionRequestParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamDecisionResult> {
    const workstreamId = this.deps.workstreams.resolveId(params.id, caller)
    this.assertRole(workstreamId, caller, ['orchestrator'])
    const floor = params.floor ?? null
    for (;;) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const replayed = findReplayedRequest(workstream, params)
      if (replayed) {
        return { decision: replayed }
      }
      const target = routingTarget(workstream)
      const decisionId = `dec_${randomUUID()}`
      const toLiaison = target === 'liaison' && floor === null
      const ask = toLiaison
        ? null
        : await this.asks.register(workstream, decisionId, target, params)
      const batchId = ask && target === 'liaison' ? this.asks.joinBatch(workstreamId) : null
      const createdAt = new Date(this.deps.now()).toISOString()
      const outcome: { replayedId: string | null; rerouted: boolean } = {
        replayedId: null,
        rerouted: false
      }
      const updated = await this.commitAsked(workstreamId, ask?.askId ?? null, (draft) => {
        const earlier = findReplayedRequest(draft, params)
        if (earlier) {
          outcome.replayedId = earlier.id
          return
        }
        if (this.asks.seatChanged(draft, target, ask)) {
          outcome.rerouted = true
          return
        }
        const decision = newDecision(draft, params, {
          decisionId,
          floor,
          toLiaison,
          askId: ask?.askId ?? null,
          batchId,
          createdAt
        })
        draft.decisions = [...(draft.decisions ?? []), decision]
        const summary = `Decision ${decision.number} requested: ${oneLine(decision.question)}`
        this.pushActivity(draft, 'decision-requested', summary, decision.id)
        enforceDecisionCap(draft)
      })
      if (outcome.rerouted) {
        this.asks.discardUnlessRecorded(workstreamId, ask?.askId ?? null)
        continue
      }
      if (outcome.replayedId !== null) {
        this.asks.discardUnlessRecorded(workstreamId, ask?.askId ?? null)
        return { decision: findDecision(updated, outcome.replayedId) }
      }
      const decision = findDecision(updated, decisionId)
      if (toLiaison) {
        if (updated.liaison?.state === 'running') {
          this.signalRequested(workstreamId, decision)
        }
      } else if (ask) {
        await this.asks.announce(updated, decision, ask, target)
      }
      return { decision }
    }
  }

  async settle(
    params: WorkstreamDecisionSettleParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamDecisionResult> {
    const workstreamId = this.deps.workstreams.resolveId(params.id, caller)
    this.assertRole(workstreamId, caller, ['liaison'])
    const choice = readChoice(this.find(workstreamId, params.decisionId), params)
    const postCommit: { run: (() => Promise<void>) | null } = { run: null }
    const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const at = this.isoNow()
      settleByLiaison(draft, params, choice, at)
      const decision = findDecision(draft, params.decisionId)
      if (decision.stage) {
        postCommit.run =
          this.stageRunner?.onSettled(workstreamId, draft, decision, choice, at) ?? null
      }
    })
    const decision = findDecision(updated, params.decisionId)
    const summary = `Decision ${decision.number} settled by the liaison`
    this.signalDecision(workstreamId, 'orchestrator', 'decision-answered', decision, summary, {
      by: 'liaison',
      answer: choice
    })
    await postCommit.run?.()
    return { decision }
  }

  async pass(
    params: WorkstreamDecisionPassParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamDecisionResult> {
    const workstreamId = this.deps.workstreams.resolveId(params.id, caller)
    this.assertRole(workstreamId, caller, ['liaison'])
    for (;;) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const current = findDecision(workstream, params.decisionId)
      requireState(current, 'awaiting-liaison')
      const presented =
        params.question !== undefined || params.options !== undefined
          ? {
              question: params.question ?? current.question,
              options: (params.options ?? current.options).map((option) => ({ ...option }))
            }
          : null
      const target = routingTarget(workstream)
      const shown = { ...current, presented }
      const ask = await this.asks.register(
        workstream,
        current.id,
        target,
        {
          question: presentedQuestion(shown),
          options: presentedOptions(shown),
          workerSessionId: current.source.workerSessionId ?? undefined
        },
        this.asks.nextGeneration(current)
      )
      const batchId = target === 'liaison' ? this.asks.joinBatch(workstreamId) : null
      const outcome = { rerouted: false }
      const updated = await this.commitAsked(workstreamId, ask.askId, (draft) => {
        const decision = findDecision(draft, params.decisionId)
        requireState(decision, 'awaiting-liaison')
        if (this.asks.seatChanged(draft, target, ask)) {
          outcome.rerouted = true
          return
        }
        decision.state = 'waiting-on-you'
        decision.presented = presented
        decision.askId = ask.askId
        decision.batchId = batchId
        decision.updatedAt = this.isoNow()
      })
      if (outcome.rerouted) {
        this.asks.discardUnlessRecorded(workstreamId, ask.askId)
        continue
      }
      const decision = findDecision(updated, params.decisionId)
      await this.asks.announce(updated, decision, ask, target)
      return { decision }
    }
  }

  /** An answer follows the decision's ask as it moves; it settles directly only while the decision holds no ask. */
  async answer(
    params: WorkstreamDecisionAnswerParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamDecisionResult> {
    const workstreamId = this.deps.workstreams.resolveId(params.id, caller)
    this.assertRole(workstreamId, caller, ['user'])
    for (;;) {
      const decision = this.find(workstreamId, params.decisionId)
      requireState(decision, 'waiting-on-you')
      const choice = readChoice(decision, params)
      if (decision.askId !== null) {
        await this.settleThroughAsk(workstreamId, decision.id, decision.askId, choice)
      }
      let after = this.find(workstreamId, decision.id)
      if (after.state === 'waiting-on-you' && after.askId === decision.askId) {
        await this.settleFromUser(workstreamId, decision.id, choice, decision.askId)
        after = this.find(workstreamId, decision.id)
      }
      if (after.state === 'waiting-on-you') {
        continue
      }
      if (!settlementMatches(after.settlement, choice)) {
        throw workstreamError('decision_state', 'That decision was answered another way first.', {
          state: after.state
        })
      }
      return { decision: after }
    }
  }

  async reopen(
    params: WorkstreamDecisionReopenParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamDecisionResult> {
    const workstreamId = this.deps.workstreams.resolveId(params.id, caller)
    this.assertRole(workstreamId, caller, ['user'])
    const choice = readChoice(this.find(workstreamId, params.decisionId), params)
    const outcome: { unchanged: boolean; run: (() => Promise<void>) | null } = {
      unchanged: false,
      run: null
    }
    const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const decision = findDecision(draft, params.decisionId)
      if (
        decision.stage &&
        (decision.settlement?.withdrawn === true ||
          decision.stage.pipelineRunId !== draft.pipelineRun?.id)
      ) {
        throw workstreamError(
          'decision_state',
          'That stage decision can no longer be reopened.',
          { state: decision.state }
        )
      }
      if (decision.stage && settlementMatches(decision.settlement, choice)) {
        outcome.unchanged = true
        return
      }
      const previous = decision.settlement
      const at = this.isoNow()
      reopenDecision(draft, params.decisionId, choice, at)
      if (decision.stage && previous) {
        outcome.run =
          this.stageRunner?.onReopened(workstreamId, draft, decision, previous, choice, at) ?? null
      }
    })
    const decision = findDecision(updated, params.decisionId)
    if (outcome.unchanged) {
      return { decision }
    }
    const summary = `You corrected decision ${decision.number}`
    this.signalDecision(workstreamId, 'orchestrator', 'decision-corrected', decision, summary, {
      by: 'user',
      answer: choice
    })
    await outcome.run?.()
    return { decision }
  }

  list(
    params: WorkstreamDecisionListParams,
    caller: WorkstreamCaller
  ): WorkstreamDecisionListResult {
    const workstreamId = this.deps.workstreams.resolveId(params.id, caller)
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const decisions = (workstream.decisions ?? []).filter(
      (decision) => params.state === undefined || decision.state === params.state
    )
    return { decisions: structuredClone(decisions), rules: structuredClone(workstream.rules ?? []) }
  }

  async addRule(
    params: WorkstreamRuleAddParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamRuleAddResult> {
    const workstreamId = this.deps.workstreams.resolveId(params.id, caller)
    const role = this.assertRole(workstreamId, caller, ['user', 'liaison'])
    const rule = await addStandingRule(
      this.ruleEdits(),
      workstreamId,
      role === 'liaison' ? 'liaison' : 'user',
      params
    )
    if (role === 'user') {
      this.send(workstreamId, 'liaison', ruleSignal(rule, `Rule added: ${rule.text}`))
    }
    return { rule }
  }

  async removeRule(params: WorkstreamRuleRemoveParams, caller: WorkstreamCaller): Promise<void> {
    const workstreamId = this.deps.workstreams.resolveId(params.id, caller)
    const role = this.assertRole(workstreamId, caller, ['user', 'liaison'])
    const rule = await removeStandingRule(this.ruleEdits(), workstreamId, params.ruleId)
    if (role === 'user') {
      this.send(workstreamId, 'liaison', ruleSignal(rule, `Rule removed: ${rule.text}`))
    }
  }

  /**
   * A worker resolved its own request or ended: its unfinished decisions are settled as withdrawn,
   * as a liaison settlement reading `Withdrawn: the worker resolved it` on a retired decision, so
   * the history stays and it can never be cited as a precedent.
   */
  withdrawForWorker(workerSessionId: string): Promise<void> {
    return this.withdrawals.withdraw(workerSessionId)
  }

  /** The liaison is gone: its queue and its asks fall back to the orchestrator's chat. */
  async onLiaisonStopped(workstreamId: string): Promise<void> {
    await this.asks.fallBack(workstreamId)
  }

  /** The liaison runs, perhaps as a replacement: its queue is signalled and asks on a dead pane move over. */
  async onLiaisonRunning(workstreamId: string): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    for (const decision of workstream.decisions ?? []) {
      if (decision.state === 'awaiting-liaison') {
        this.signalRequested(workstreamId, decision)
      }
    }
    await this.asks.moveToLiaisonPane(workstreamId)
  }

  /** Records a decision that has an ask, withdrawing the ask unless the record already holds it for a decision. */
  private async commitAsked(
    workstreamId: string,
    askId: string | null,
    change: (draft: Workstream) => void
  ): Promise<Workstream> {
    try {
      return await this.deps.workstreams.mutate(workstreamId, change)
    } catch (error) {
      this.asks.discardUnlessRecorded(workstreamId, askId)
      throw error
    }
  }

  /**
   * Answers through the decision's ask. When the registry already holds an answer the ledger takes
   * that one, never the caller's, so a losing answer cannot replace the winner's.
   */
  private async settleThroughAsk(
    workstreamId: string,
    decisionId: string,
    askId: string,
    choice: UserAnswer
  ): Promise<void> {
    if (this.asks.answer(askId, choice)) {
      await this.settling.get(askId)
      return
    }
    const ended = await this.asks.endedOutcome(askId)
    if (ended?.answer) {
      await this.settleFromUser(workstreamId, decisionId, ended.answer, askId)
    } else if (ended) {
      await this.settling.get(askId)
      await this.asks.release({ workstreamId, decisionId }, askId)
    }
  }

  private ruleEdits(): RuleEditHost {
    return {
      mutate: (id, change) => this.deps.workstreams.mutate(id, change),
      now: () => this.isoNow()
    }
  }

  private find(workstreamId: string, decisionId: string): Decision {
    return findDecision(this.deps.workstreams.get(workstreamId).workstream, decisionId)
  }

  private signalRequested(workstreamId: string, decision: Decision): void {
    const summary = `Decision ${decision.number} needs a settlement`
    this.signalDecision(workstreamId, 'liaison', 'decision-requested', decision, summary)
  }

  private signalDecision(
    workstreamId: string,
    target: DecisionTarget,
    kind: LiaisonSignalKind,
    decision: Decision,
    summary: string,
    extra: { by?: 'user' | 'liaison'; answer?: UserAnswer } = {}
  ): void {
    this.send(workstreamId, target, decisionSignal(kind, decision, summary, extra))
  }

  private assertRole(
    workstreamId: string,
    caller: WorkstreamCaller,
    allowed: readonly DecisionRole[]
  ): DecisionRole {
    const role = this.deps.roleOf(workstreamId, caller)
    if (!allowed.includes(role)) {
      throw workstreamError('caller_not_allowed', `A ${role} cannot do that.`, { role })
    }
    return role
  }

  private isoNow(): string {
    return new Date(this.deps.now()).toISOString()
  }

  private pushActivity(
    draft: Workstream,
    kind: ActivityKind,
    summary: string,
    subject: string
  ): void {
    draft.activity.push({ at: this.isoNow(), kind, summary, subject })
  }

  private send(workstreamId: string, target: DecisionTarget, signal: LiaisonSignal): void {
    try {
      this.deps.signal(workstreamId, target, signal)
    } catch (error) {
      console.warn('[workstreams] could not signal', target, signal.kind, error)
    }
  }

  private onAskChanged(event: AskRegistryEvent): void {
    if (!isTerminalAskStatus(event.status)) {
      return
    }
    const owner = this.asks.claim(event.askId)
    if (!owner) {
      return
    }
    const answer =
      event.status === 'answered' || event.status === 'partial' ? readAnswer(event) : null
    const work = (
      answer
        ? this.settleFromUser(
            owner.workstreamId,
            owner.decisionId,
            userAnswerOf(answer),
            event.askId
          )
        : this.asks.release(owner, event.askId)
    ).finally(() => {
      this.settling.delete(event.askId)
    })
    work.catch((error: unknown) => {
      console.warn('[workstreams] could not settle a decision ask', owner.decisionId, error)
    })
    this.settling.set(event.askId, work)
  }

  /** Settles only a decision that still holds `expectedAskId`, then closes whatever ask it held. */
  private async settleFromUser(
    workstreamId: string,
    decisionId: string,
    answer: UserAnswer,
    expectedAskId: string | null
  ): Promise<void> {
    const outcome: {
      settled: { askId: string | null; batchId: string | null } | null
      postCommit: (() => Promise<void>) | null
    } = {
      settled: null,
      postCommit: null
    }
    const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const decision = (draft.decisions ?? []).find((candidate) => candidate.id === decisionId)
      if (!decision || decision.state !== 'waiting-on-you' || decision.askId !== expectedAskId) {
        return
      }
      const at = this.isoNow()
      outcome.settled = { askId: decision.askId, batchId: decision.batchId }
      decision.state = 'settled'
      decision.askId = null
      decision.settlement = settlementOf('user', answer, null, false, at)
      decision.updatedAt = at
      this.pushActivity(
        draft,
        'decision-settled',
        `Decision ${decision.number} answered: ${oneLine(answer.label)}`,
        decision.id
      )
      enforceDecisionCap(draft, decision.id)
      if (decision.stage) {
        outcome.postCommit =
          this.stageRunner?.onSettled(workstreamId, draft, decision, answer, at) ?? null
      }
    })
    if (outcome.settled === null) {
      return
    }
    const decision = findDecision(updated, decisionId)
    if (outcome.settled.askId !== null) {
      this.asks.withdraw(outcome.settled.askId)
    }
    this.asks.retireNotice(updated, workstreamId, outcome.settled)
    const summary = `You answered decision ${decision.number}`
    for (const target of ['orchestrator', 'liaison'] as const) {
      this.signalDecision(workstreamId, target, 'decision-answered', decision, summary, {
        by: 'user',
        answer
      })
    }
    await outcome.postCommit?.()
  }
}

let installed: WorkstreamDecisions | null = null

export function setWorkstreamDecisions(decisions: WorkstreamDecisions | null): void {
  installed = decisions
}

export function getWorkstreamDecisions(): WorkstreamDecisions {
  if (!installed) {
    throw workstreamError('liaison_not_enabled', 'The workstream liaison is not available.')
  }
  return installed
}
