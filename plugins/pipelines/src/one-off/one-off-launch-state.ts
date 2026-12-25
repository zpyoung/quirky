import { z } from 'zod'
import type { LaunchState } from '../contracts/pipelines-exports-v2'
import { stageUsesHandoffs } from '../domain/stage-sides'
import type { PipelineRunRecord } from '../engine/run-state'
import type { PipelineRunStore } from '../engine/run-store'
import { STAGE_LAUNCH, unresolvedStageLaunch } from '../engine/stage-launch-intent'
import { isUnnamedSession } from '../engine/unconfirmed-start'
import { oneOffStageAgentRole } from './one-off-stage-launch'

export const UNCONFIRMED_LAUNCH =
  'Quirky could not confirm the agent started. Check Agent sessions, or stop this run.'

const UNNAMED_LAUNCH =
  'The agent reported, but Quirky never learned which session it runs in. Check Agent sessions.'

const refusal = z.object({ reason: z.string() })

/** Whether a one-off's current stage has a confirmed agent. A history row alone never says so. */
export function oneOffLaunchState(
  runs: PipelineRunStore,
  run: PipelineRunRecord | null
): LaunchState | null {
  const stage = run?.definition.stages.find((candidate) => candidate.id === run.currentStageId)
  const state = stage ? run?.stages[stage.id] : undefined
  if (!run?.oneOff) {
    return null
  }
  if (run.status !== 'running' || !stage || !state) {
    return { state: 'saved' }
  }
  const key = { runId: run.runId, stageId: stage.id }
  const at = { stageId: stage.id, attempt: state.attempts + 1 }
  const unresolved = unresolvedStageLaunch(runs, run, stage.id)
  if (unresolved) {
    return unresolved.status === 'unknown'
      ? { state: 'unknown', reason: UNCONFIRMED_LAUNCH }
      : // its agent's own report can raise the attempts before the launch is answered.
        { state: 'pending', ...at, attempt: (unresolved.intent?.attempts ?? state.attempts) + 1 }
  }
  if (oneOffStageAgentRole(run, stage)) {
    const failed = runs.findStageEffect(run.projectKey, STAGE_LAUNCH, key, ['failed'])
    const parsed = refusal.safeParse(failed?.result)
    // an agent is due, so with nothing saved yet it is still on its way.
    return parsed.success
      ? { state: 'refused', reason: parsed.data.reason }
      : { state: 'pending', ...at }
  }
  const bound = state.sessions.at(-1)
  if (bound && isUnnamedSession(bound.sessionId)) {
    return { state: 'unknown', reason: UNNAMED_LAUNCH }
  }
  return bound
    ? {
        state: 'confirmed',
        stageId: stage.id,
        attempt: bound.attempt,
        sessionId: bound.sessionId,
        hostId: bound.hostId,
        workspaceId: run.oneOff.workspaceId
      }
    : { state: 'saved' }
}

/** A start whose agent is not confirmed reads `unconfirmed` to the person who asked for it. */
export function presentOneOffStart<
  T extends { status: 'started'; run: PipelineRunRecord } | { status: 'refused' }
>(runs: PipelineRunStore, result: T) {
  if (result.status !== 'started') {
    return result
  }
  const launch = oneOffLaunchState(runs, result.run)
  return launch && launch.state !== 'confirmed' && launch.state !== 'saved'
    ? { status: 'unconfirmed' as const, run: result.run, launch }
    : result
}

/**
 * Whether an agent's hand-over names the launch bound to the stage. It shows which launch the
 * caller claims, not who is calling. Runs saved without `launchFence` are not checked. A stage with a
 * handoff takes only its newest launch, even before that is confirmed.
 */
export function checkStageLaunch(
  runs: PipelineRunStore,
  run: PipelineRunRecord | null,
  stageId: string,
  launch: string | undefined
): 'accepted' | 'unconfirmed' | 'stale' {
  if (!run?.oneOff?.launchFence || run.status !== 'running' || run.currentStageId !== stageId) {
    return 'accepted'
  }
  const unresolved = unresolvedStageLaunch(runs, run, stageId)
  const stage = run.definition.stages.find((s) => s.id === stageId)
  const sessions = run.stages[stageId]?.sessions ?? []
  if (stage && stageUsesHandoffs(stage)) {
    const newest =
      (unresolved && run.stages[stageId]?.startingHandoff?.launch) ??
      sessions.at(-1)?.launchOperationId
    return launch !== undefined && launch === newest ? 'accepted' : 'stale'
  }
  if (launch && unresolved?.intent?.request.operationId === launch) {
    return 'unconfirmed'
  }
  const reviewed = stage?.gate.kind === 'reviewer'
  // a review stage has two agents that hand it over: the author and then the reviewer.
  const author = sessions.findLastIndex((s) => s.role !== 'check')
  // a review from before the author's latest launch was about work that has since been replaced.
  const reviewer = sessions.slice(author + 1).findLast((s) => s.role === 'check')
  const current = reviewed ? [sessions[author], reviewer] : [sessions.at(-1)]
  return launch && current.some((s) => s?.launchOperationId === launch) ? 'accepted' : 'stale'
}

/** The session that a launch ID named in a hand-over or a verdict was bound to. */
export function launchedSessionId(
  run: PipelineRunRecord | null,
  stageId: string,
  launch: string | undefined
): string | null {
  const sessions = (launch && run?.stages[stageId]?.sessions) || []
  return sessions.find((s) => s.launchOperationId === launch)?.sessionId ?? null
}
