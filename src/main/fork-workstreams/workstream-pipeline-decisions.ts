import { randomUUID } from 'node:crypto'
import { stageDecisionFloor } from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  Decision,
  DecisionFloor,
  DecisionSettlement
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { StageDecisionMeta } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  ActivityKind,
  Workstream,
  WorkstreamDecisionPassParams,
  WorkstreamDecisionRequestParams,
  WorkstreamDecisionResult
} from '../../shared/fork-workstreams/workstream-types'
import { type DecisionAsks, routingTarget } from './workstream-decision-asks'
import {
  enforceDecisionCap,
  findDecision,
  findReplayedRequest,
  newDecision,
  oneLine,
  presentedOptions,
  presentedQuestion,
  reopenDecision,
  requireState,
  settlementMatches,
  settlementOf,
  type UserAnswer
} from './workstream-decision-records'
import { workstreamError } from './workstream-escalation-port'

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

export type StageHookRunner = {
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

export function bindStageHooks<TEffect>(hooks: WorkstreamStageHooks<TEffect>): StageHookRunner {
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

export function findUnsettledPipelineDecision(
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

export function resolvePipelineFloor(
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

export function applyReopenInDraft(
  workstreamId: string,
  draft: Workstream,
  decisionId: string,
  choice: UserAnswer,
  at: string,
  stageRunner: StageHookRunner | null
): { unchanged: boolean; run: (() => Promise<void>) | null } {
  const decision = findDecision(draft, decisionId)
  if (
    decision.stage &&
    (decision.settlement?.withdrawn === true ||
      decision.stage.pipelineRunId !== draft.pipelineRun?.id)
  ) {
    throw workstreamError('decision_state', 'That stage decision can no longer be reopened.', {
      state: decision.state
    })
  }
  if (decision.stage && settlementMatches(decision.settlement, choice)) {
    return { unchanged: true, run: null }
  }
  const previous = decision.settlement
  reopenDecision(draft, decisionId, choice, at)
  const run =
    decision.stage && previous
      ? (stageRunner?.onReopened(workstreamId, draft, decision, previous, choice, at) ?? null)
      : null
  return { unchanged: false, run }
}

export function applyUserSettlementInDraft(
  workstreamId: string,
  draft: Workstream,
  decisionId: string,
  answer: UserAnswer,
  expectedAskId: string | null,
  at: string,
  stageRunner: StageHookRunner | null,
  pushActivity: (draft: Workstream, kind: ActivityKind, summary: string, subject: string) => void
): {
  settled: { decisionId: string; askId: string | null; batchId: string | null } | null
  postCommit: (() => Promise<void>) | null
} {
  const decision = (draft.decisions ?? []).find((candidate) => candidate.id === decisionId)
  if (!decision || decision.state !== 'waiting-on-you' || decision.askId !== expectedAskId) {
    return { settled: null, postCommit: null }
  }
  const settled = { decisionId: decision.id, askId: decision.askId, batchId: decision.batchId }
  decision.state = 'settled'
  decision.askId = null
  decision.settlement = settlementOf('user', answer, null, false, at)
  decision.updatedAt = at
  pushActivity(
    draft,
    'decision-settled',
    `Decision ${decision.number} answered: ${oneLine(answer.label)}`,
    decision.id
  )
  enforceDecisionCap(draft, decision.id)
  const postCommit = decision.stage
    ? (stageRunner?.onSettled(workstreamId, draft, decision, answer, at) ?? null)
    : null
  return { settled, postCommit }
}

export type DecisionFilingHost = {
  workstreams: {
    get(id: string): { workstream: Workstream }
  }
  asks: DecisionAsks
  now(): number
  commitAsked(
    workstreamId: string,
    askId: string | null,
    change: (draft: Workstream) => void
  ): Promise<Workstream>
  pushActivity(draft: Workstream, kind: ActivityKind, summary: string, subject: string): void
  signalRequested(workstreamId: string, decision: Decision): void
}

type DecisionFilingStrategy = {
  params: WorkstreamDecisionRequestParams
  sourceKind?: 'pipeline'
  skipBatchWindow: boolean
  findExisting(workstream: Workstream): Decision | null
  resolveFloor(workstream: Workstream): DecisionFloor | null
}

async function runDecisionFiling(
  host: DecisionFilingHost,
  workstreamId: string,
  strategy: DecisionFilingStrategy
): Promise<WorkstreamDecisionResult> {
  for (;;) {
    const { workstream } = host.workstreams.get(workstreamId)
    const existing = strategy.findExisting(workstream)
    if (existing) {
      return { decision: existing }
    }
    const floor = strategy.resolveFloor(workstream)
    const target = routingTarget(workstream)
    const decisionId = `dec_${randomUUID()}`
    const toLiaison = target === 'liaison' && floor === null
    const ask = toLiaison
      ? null
      : await host.asks.register(workstream, decisionId, target, strategy.params)
    const batchId =
      ask && target === 'liaison' && !strategy.skipBatchWindow
        ? host.asks.joinBatch(workstreamId)
        : null
    const createdAt = new Date(host.now()).toISOString()
    const outcome: { existingId: string | null; rerouted: boolean } = {
      existingId: null,
      rerouted: false
    }
    const updated = await host.commitAsked(workstreamId, ask?.askId ?? null, (draft) => {
      const earlier = strategy.findExisting(draft)
      if (earlier) {
        outcome.existingId = earlier.id
        return
      }
      const commitFloor = strategy.resolveFloor(draft)
      if (
        host.asks.seatChanged(draft, target, ask) ||
        (target === 'liaison' && (commitFloor === null) !== toLiaison)
      ) {
        outcome.rerouted = true
        return
      }
      const decision = newDecision(draft, strategy.params, {
        decisionId,
        floor: commitFloor,
        toLiaison,
        askId: ask?.askId ?? null,
        batchId,
        createdAt,
        ...(strategy.sourceKind ? { sourceKind: strategy.sourceKind } : {})
      })
      draft.decisions = [...(draft.decisions ?? []), decision]
      const summary = `Decision ${decision.number} requested: ${oneLine(decision.question)}`
      host.pushActivity(draft, 'decision-requested', summary, decision.id)
      enforceDecisionCap(draft)
    })
    if (outcome.rerouted) {
      host.asks.discardUnlessRecorded(workstreamId, ask?.askId ?? null)
      continue
    }
    if (outcome.existingId !== null) {
      host.asks.discardUnlessRecorded(workstreamId, ask?.askId ?? null)
      return { decision: findDecision(updated, outcome.existingId) }
    }
    const decision = findDecision(updated, decisionId)
    if (toLiaison) {
      if (updated.liaison?.state === 'running') {
        host.signalRequested(workstreamId, decision)
      }
    } else if (ask) {
      await host.asks.announce(
        updated,
        decision,
        ask,
        strategy.skipBatchWindow ? 'orchestrator' : target
      )
    }
    return { decision }
  }
}

export function commitStandardDecision(
  host: DecisionFilingHost,
  workstreamId: string,
  params: WorkstreamDecisionRequestParams
): Promise<WorkstreamDecisionResult> {
  const floor = params.floor ?? null
  return runDecisionFiling(host, workstreamId, {
    params,
    skipBatchWindow: false,
    findExisting: (workstream) => findReplayedRequest(workstream, params),
    resolveFloor: () => floor
  })
}

export function commitPipelineDecision(
  host: DecisionFilingHost,
  workstreamId: string,
  params: WorkstreamPipelineDecisionParams
): Promise<WorkstreamDecisionResult> {
  const requestParams: WorkstreamPipelineDecisionParams & { requestId: string } = {
    ...params,
    requestId: `pipeline:${randomUUID()}`
  }
  return runDecisionFiling(host, workstreamId, {
    params: requestParams,
    sourceKind: 'pipeline',
    skipBatchWindow: Boolean(params.skipBatchWindow),
    findExisting: (workstream) => findUnsettledPipelineDecision(workstream, params.stage),
    resolveFloor: (workstream) => resolvePipelineFloor(workstream, params)
  })
}

function requireDecisionPassOwner(workstream: Workstream, liaisonSessionId: string | null): void {
  if (
    liaisonSessionId === null ||
    workstream.settings.liaisonEnabled !== true ||
    workstream.liaison?.agentSessionId !== liaisonSessionId
  ) {
    throw workstreamError(
      'caller_not_allowed',
      'Only the current enabled liaison can pass a decision.'
    )
  }
}

export async function commitDecisionPass(
  host: DecisionFilingHost,
  workstreamId: string,
  params: WorkstreamDecisionPassParams,
  liaisonSessionId: string | null
): Promise<WorkstreamDecisionResult> {
  for (;;) {
    const { workstream } = host.workstreams.get(workstreamId)
    requireDecisionPassOwner(workstream, liaisonSessionId)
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
    const ask = await host.asks.register(
      workstream,
      current.id,
      target,
      {
        question: presentedQuestion(shown),
        options: presentedOptions(shown),
        workerSessionId: current.source.workerSessionId ?? undefined
      },
      host.asks.nextGeneration(current)
    )
    const outcome = { rerouted: false }
    const updated = await host.commitAsked(workstreamId, ask.askId, (draft) => {
      requireDecisionPassOwner(draft, liaisonSessionId)
      const decision = findDecision(draft, params.decisionId)
      requireState(decision, 'awaiting-liaison')
      if (host.asks.seatChanged(draft, target, ask)) {
        outcome.rerouted = true
        return
      }
      decision.state = 'waiting-on-you'
      decision.presented = presented
      decision.askId = ask.askId
      decision.batchId = target === 'liaison' ? host.asks.joinBatch(workstreamId) : null
      decision.updatedAt = new Date(host.now()).toISOString()
    })
    if (outcome.rerouted) {
      host.asks.discardUnlessRecorded(workstreamId, ask.askId)
      continue
    }
    const decision = findDecision(updated, params.decisionId)
    await host.asks.announce(updated, decision, ask, target)
    return { decision }
  }
}
