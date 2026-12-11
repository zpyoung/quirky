import {
  effectiveRelaunches,
  effectiveRoundCap,
  isOneShotReviewer
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  PipelineRun,
  PipelineStage,
  StageRunState,
  StageSessionBinding,
  StageSessionRole
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { reviewerRevisionApproved } from './pipeline-review-revision'
import { findUnfinishedEndedBinding, findUnsettledStageDecision } from './pipeline-stage-helpers'
import { workstreamError } from './workstream-escalation-port'

type PlanArgs = {
  workstream: Workstream
  run: PipelineRun
  stage: PipelineStage
  state: StageRunState
  role: StageSessionRole
  memberKey: string | null
  explicitRelaunch: boolean
}

function planOneShotRevision(args: PlanArgs) {
  const { workstream, run, stage, state, role, memberKey, explicitRelaunch } = args
  if (role === 'work') {
    if (state.verdicts.some((verdict) => verdict.status === 'fail')) {
      throw workstreamError(
        'round_check_required',
        'Use the approved fix session to address reviewer findings.'
      )
    }
    return null
  }
  const verdict = state.verdicts.findLast((entry) => entry.memberKey === (memberKey ?? '_home_'))
  if (verdict?.status !== 'fail') {
    if (role === 'fix') {
      throw workstreamError(
        'round_check_required',
        'No failed review to revise for this workspace.'
      )
    }
    return verdict && verdict.round > 1 ? { round: verdict.round, unfinished: null } : null
  }
  if (!reviewerRevisionApproved(workstream, run.id, stage.id, verdict.round)) {
    throw workstreamError(
      'round_check_required',
      'The owner must allow a revision after the failed review.'
    )
  }
  const round = verdict.round + 1
  let fix: StageSessionBinding | undefined
  let check: StageSessionBinding | undefined
  for (let i = state.sessions.length - 1; i >= 0 && (!fix || !check); i -= 1) {
    const binding = state.sessions[i]!
    if (binding.round === round && binding.memberKey === memberKey) {
      if (binding.role === 'fix') {
        fix ??= binding
      } else if (binding.role === 'check') {
        check ??= binding
      }
    }
  }
  if ((role === 'check' && !fix) || (role === 'fix' && check)) {
    throw workstreamError(
      'round_check_required',
      'The approved revision allows one fix followed by a fresh check.'
    )
  }
  const previous = role === 'fix' ? fix : check
  if (previous ? !explicitRelaunch || previous.endedAt === null : explicitRelaunch) {
    throw workstreamError(
      'round_check_required',
      previous
        ? `The approved revision already has a ${role} session.`
        : `Launch the approved revision's ${role} session without relaunching.`
    )
  }
  return { round, unfinished: previous ?? null }
}

export function planRoundAndRelaunch(args: PlanArgs) {
  const { workstream, run, stage, state, role, memberKey, explicitRelaunch } = args
  const currentRound = stage.rounds ? Math.max(1, state.round) : null
  const roundCapDecisionOpen = Boolean(
    findUnsettledStageDecision(workstream, run.id, stage.id, 'round-cap')
  )
  const buildPlan = (
    targetRound: number | null,
    unfinished: StageSessionBinding | null,
    roundCapExceeded: boolean,
    hasFailVerdictInRound: boolean
  ) => {
    const isRelaunch = explicitRelaunch || unfinished !== null
    return {
      targetRound,
      isRelaunch,
      relaunchOfSessionId: unfinished?.sessionId ?? null,
      relaunchBudgetExhausted: isRelaunch && state.relaunches >= effectiveRelaunches(stage, state),
      roundCapExceeded,
      hasFailVerdictInRound,
      roundCapDecisionOpen
    }
  }

  if (!stage.rounds) {
    const revision = isOneShotReviewer(stage) ? planOneShotRevision(args) : null
    return revision
      ? buildPlan(revision.round, revision.unfinished, false, false)
      : buildPlan(null, findUnfinishedEndedBinding(state, role, null, memberKey), false, false)
  }

  const cap = effectiveRoundCap(stage, state)
  const roundNow = currentRound ?? 1
  const verdictKey = memberKey ?? '_home_'
  if (stage.rounds.mode === 'check-then-fix') {
    if (role === 'fix') {
      const hasFail = state.verdicts.some(
        (v) =>
          v.round === roundNow &&
          v.status === 'fail' &&
          (memberKey === null || v.memberKey === verdictKey)
      )
      return buildPlan(
        roundNow,
        findUnfinishedEndedBinding(state, 'fix', roundNow, memberKey),
        roundNow > cap,
        hasFail
      )
    }
    const unfinished = findUnfinishedEndedBinding(state, 'check', roundNow, memberKey)
    const isRelaunch = explicitRelaunch || unfinished !== null
    const alreadyHasVerdict = state.verdicts.some(
      (v) => v.round === roundNow && v.memberKey === verdictKey
    )
    const targetRound = isRelaunch ? roundNow : alreadyHasVerdict ? roundNow + 1 : roundNow
    return buildPlan(targetRound, unfinished, targetRound > cap, false)
  }

  const unfinished = findUnfinishedEndedBinding(state, 'work', roundNow, memberKey)
  const roundAlreadyStarted =
    state.rounds.some((record) => record.round === roundNow) ||
    state.sessions.some(
      (s) => s.role === 'work' && s.round === roundNow && s.memberKey === memberKey
    )
  const targetRound =
    explicitRelaunch || unfinished !== null
      ? roundNow
      : roundAlreadyStarted
        ? roundNow + 1
        : roundNow
  return buildPlan(targetRound, unfinished, targetRound > cap, false)
}
