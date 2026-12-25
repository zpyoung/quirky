import { z } from 'zod'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageUsesHandoffs } from '../domain/stage-sides'
import { reportKey, sentReportId } from './reviewer-report-id'
import type { StageSessionBinding } from './run-state'
import type { EffectSettlement, PipelineRunStore } from './run-store'
import { launchRound, STAGE_LAUNCH, type StageLaunchIntent } from './stage-launch-intent'
import { dropEarlierTest, isUnnamedSession, settleStart, startOf } from './unconfirmed-start'

export type SessionLaunchResult =
  | { status: 'started'; sessionId: string }
  /** The agent started, but the stage had moved on, so the run does not name it. */
  | { status: 'superseded'; sessionId: string }

type StartedSession = Pick<
  StageSessionBinding,
  'sessionId' | 'surface' | 'agent' | 'model' | 'startedAt'
>

const settledLaunch = z.object({ sessionId: z.string() })

export function settledLaunchResult(
  runs: PipelineRunStore,
  projectKey: string,
  { runId, stageId, request }: Pick<StageLaunchIntent, 'runId' | 'stageId' | 'request'>
): SessionLaunchResult | null {
  const stored = runs.readEffect(projectKey, request.operationId, STAGE_LAUNCH)
  if (stored?.status !== 'succeeded') {
    return null
  }
  const { sessionId } = settledLaunch.parse(stored.result)
  const sessions = runs.getRun(projectKey, runId)?.stages[stageId]?.sessions ?? []
  const bound = sessions.some((s) => s.sessionId === sessionId)
  return { status: bound ? 'started' : 'superseded', sessionId }
}

/** Binds the session and settles its receipt in one write, unless the stage has moved on. */
export function bindStageSession(
  { runs, nowIso }: { runs: PipelineRunStore; nowIso: () => string },
  projectKey: string,
  stage: PipelineStage,
  intent: StageLaunchIntent,
  started: StartedSession
): SessionLaunchResult {
  const { memberKey, hostId, role, operationId, expectedEpoch } = intent.request
  const { sessionId } = started
  const usesHandoffs = stageUsesHandoffs(stage)
  // no answer ever named this session, so its receipt goes on saying that.
  const isUnnamed = isUnnamedSession(sessionId)
  const settlement = (bound: 'bound' | 'superseded'): EffectSettlement => ({
    operationId,
    kind: STAGE_LAUNCH,
    status: 'succeeded',
    result: { sessionId, workspaceId: intent.identity.workspaceId, hostId, bound }
  })
  const settle = (bound: 'bound' | 'superseded') => {
    if (!isUnnamed) {
      runs.settleEffect(projectKey, settlement(bound))
    }
  }
  for (let tries = 1; ; tries += 1) {
    const fresh = runs.getRun(projectKey, intent.runId)
    const state = fresh?.stages[stage.id]
    if (state?.sessions.some((s) => s.sessionId === sessionId)) {
      settle('bound')
      return { status: 'started', sessionId }
    }
    // an agent's own report can end the attempt or the round before its start is answered.
    const start = startOf(fresh, intent)
    if (
      !fresh ||
      !state ||
      fresh.status !== 'running' ||
      fresh.currentStageId !== stage.id ||
      fresh.scopeEpoch !== expectedEpoch ||
      (usesHandoffs ? !start : state.attempts !== intent.attempts || state.round !== intent.round)
    ) {
      settle('superseded')
      return { status: 'superseded', sessionId }
    }
    const round = launchRound(intent)
    if (!start) {
      state.round = round
      dropEarlierTest(fresh, state, role)
    }
    const { ended = [], awaitsReview, id, steering = [] } = start ?? {}
    const end = isUnnamed ? ended.at(-1) : ended.find((entry) => entry.sessionId === sessionId)
    const reportId = sentReportId(runs, fresh, intent.request, nowIso())
    state.sessions.push({
      sessionId,
      role,
      memberKey,
      hostId,
      surface: started.surface,
      agent: started.agent,
      model: started.model,
      family: intent.family,
      castReason: intent.castReason,
      round: stage.rounds ? round : null,
      attempt: intent.attempts + 1,
      relaunchOf: intent.relaunchOf,
      taintedAsAuthor: false,
      startedAt: started.startedAt,
      endedAt: end?.at ?? null,
      outcome: end?.outcome ?? 'running',
      launchOperationId: operationId,
      attemptKey: intent.attemptKey,
      ...(reportId ? { reportKey: reportKey(reportId) } : {}),
      ...(awaitsReview ? { awaitsReview } : {}),
      ...(id ? { handoff: { id, steering } } : {})
    })
    if (start) {
      settleStart(start)
      state.relaunches += intent.relaunchOf ? 1 : 0
    }
    if (role === 'work' || role === 'fix') {
      if (!fresh.authorSessionIds.includes(sessionId)) {
        fresh.authorSessionIds.push(sessionId)
      }
      const famList = fresh.authorFamiliesByMember[memberKey] ?? []
      if (!famList.includes(intent.family)) {
        famList.push(intent.family)
        fresh.authorFamiliesByMember[memberKey] = famList
      }
    }
    const expectedRevision = fresh.revision
    // raising it would discard the check of an agent that handed over before its start was answered.
    if (!start || state.status !== 'checking-gate') {
      fresh.revision += 1
    }
    fresh.updatedAt = nowIso()
    try {
      runs.commitRun(fresh, expectedRevision, isUnnamed ? {} : { settle: settlement('bound') })
      return { status: 'started', sessionId }
    } catch (error) {
      if (tries >= 3 || !(error instanceof Error) || error.message !== 'stale_run_revision') {
        throw error
      }
    }
  }
}
