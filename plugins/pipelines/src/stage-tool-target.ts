import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { PipelineEngine } from './engine/pipeline-engine'
import type { PipelineRunRecord } from './engine/run-state'
import type { PipelineRunStore } from './engine/run-store'
import type { WorkstreamsScopePort } from './engine/scope-port'
import type { GateExecutionPorts } from './gates/gate-evaluator'

export type StageToolDeps = {
  runs: PipelineRunStore
  scope: WorkstreamsScopePort
  engine: { launchStageWorker: PipelineEngine['launchStageWorker'] }
  gates: GateExecutionPorts
}

export const TOKEN_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/

export class StageToolError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

const OWNER_KINDS = { desktop: true, 'paired-device': true, avatar: true }

export function sourceSession(context: Context): string | null {
  return context.invocation?.source?.session ?? null
}

export function isOwnerCaller(context: Context): boolean {
  return Object.hasOwn(OWNER_KINDS, context.invocation?.kind ?? '')
}

export function requireCoordinator(context: Context, orchestratorSessionId: string | null): string {
  const session = sourceSession(context)
  if (!session || session !== orchestratorSessionId) {
    throw new StageToolError(
      'coordinator_only',
      'Only the verified coordinator of this workstream can do that.'
    )
  }
  return session
}

export const targetInput = z.strictObject({
  scopeId: z.string().regex(TOKEN_ID).optional(),
  runId: z.string().regex(TOKEN_ID).optional(),
  stageId: z.string().min(1).max(128).optional()
})

export type StageTarget = {
  run: PipelineRunRecord
  stage: PipelineRunRecord['definition']['stages'][number]
  state: PipelineRunRecord['stages'][string]
  snapshot: {
    orchestratorSessionId: string | null
    members: { memberKey: string; hostId: string; ownership: string }[]
  }
}

export async function resolveTarget(
  deps: StageToolDeps,
  projectKey: string,
  input: { scopeId?: string; runId?: string; stageId?: string }
) {
  const run = input.runId
    ? deps.runs.getRun(projectKey, input.runId)
    : input.scopeId
      ? deps.runs.getActiveRunByScope(projectKey, input.scopeId)
      : null
  if (!run) {
    throw new StageToolError(
      'pipeline_not_found',
      'No pipeline run matches. Name the workstream with scopeId or the run with runId.'
    )
  }
  const fetched = await deps.scope.get(projectKey, run.scopeId).catch(function () {
    return null
  })
  if (!fetched?.found) {
    throw new StageToolError('scope_unavailable', 'The workstream of this run cannot be read now.')
  }
  const stageId = input.stageId ?? run.currentStageId
  if (!stageId) {
    throw new StageToolError('stage_not_found', 'No current stage is set.')
  }
  const stage = run.definition.stages.find(function (one) {
    return one.id === stageId
  })
  const state = run.stages[stageId]
  if (!stage || !state) {
    throw new StageToolError('stage_not_found', `Stage "${stageId}" not found.`)
  }
  return { run, stage, state, snapshot: fetched.snapshot }
}

export function isBoundSession(context: Context, target: StageTarget): boolean {
  const session = sourceSession(context)
  if (!session) {
    return false
  }
  return target.state.sessions.some(function (binding) {
    if (binding.sessionId !== session) {
      return false
    }
    return binding.endedAt === null
  })
}

export function liveBinding(
  target: StageTarget,
  session: string | null
): StageTarget['state']['sessions'][number] | undefined {
  if (!session) {
    return undefined
  }
  return target.state.sessions.find(function (binding) {
    if (binding.sessionId !== session) {
      return false
    }
    return binding.endedAt === null
  })
}

export function previousHandoff(run: PipelineRunRecord, stageId: string): string | null {
  const stages = run.definition.stages
  const index = stages.findIndex(function (one) {
    return one.id === stageId
  })
  for (let i = Math.max(0, index - 1); i !== -1; i -= 1) {
    const prior = stages[i]
    const state = prior ? run.stages[prior.id] : undefined
    if (state) {
      if (state.status !== 'skipped') {
        if (state.handoffNote) {
          return state.handoffNote
        }
      }
    }
  }
  return null
}

export function requireCurrent(target: StageTarget) {
  if (target.run.status !== 'running' || target.run.currentStageId !== target.stage.id) {
    throw new StageToolError(
      'stage_not_current',
      `Stage "${target.stage.id}" is not the current stage.`
    )
  }
}

/** The stage state a caller may see: no locked-test contents, launch tokens or filing internals. */
export function projectStageState(state: PipelineRunRecord['stages'][string]) {
  return {
    status: state.status,
    round: state.round,
    attempts: state.attempts,
    relaunches: state.relaunches,
    handoffNote: state.handoffNote,
    outputs: state.outputs,
    skippedBy: state.skippedBy,
    skipReason: state.skipReason,
    passedBy: state.passedBy,
    declaredTest: state.declaredTest
      ? {
          memberKey: state.declaredTest.memberKey,
          command: state.declaredTest.command,
          testFilePath: state.declaredTest.testFilePath
        }
      : null,
    lockedTest: state.lockedTest
      ? {
          memberKey: state.lockedTest.memberKey,
          command: state.lockedTest.command,
          testFilePath: state.lockedTest.testFilePath,
          commitOid: state.lockedTest.commitOid,
          contentsSha256: state.lockedTest.contentsSha256
        }
      : null,
    sessions: state.sessions.map(function (binding) {
      return {
        sessionId: binding.sessionId,
        role: binding.role,
        memberKey: binding.memberKey,
        surface: binding.surface,
        agent: binding.agent,
        model: binding.model,
        round: binding.round,
        attempt: binding.attempt,
        startedAt: binding.startedAt,
        endedAt: binding.endedAt,
        outcome: binding.outcome
      }
    }),
    verdicts: state.verdicts.map(function (verdict) {
      return {
        round: verdict.round,
        memberKey: verdict.memberKey,
        status: verdict.status,
        summary: verdict.summary,
        at: verdict.at,
        reviewedHeadOid: verdict.reviewedHeadOid,
        findingKeys: verdict.findingKeys
      }
    }),
    gateResults: state.gateResults.map(function (result) {
      return {
        memberKey: result.memberKey,
        check: result.check,
        outcome: result.outcome,
        reason: result.reason,
        attempt: result.attempt,
        round: result.round
      }
    }),
    pendingDecisions: state.decisions
      .filter(function (decision) {
        return decision.state === 'pending'
      })
      .map(function (decision) {
        return { decisionId: decision.decisionId, kind: decision.kind, round: decision.round }
      })
  }
}
