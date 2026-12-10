import { isTuiAgent } from '../tui-agent-config'
import type { Decision, DecisionOption, DecisionSettler } from './workstream-decision-types'
import type {
  PipelineSignalKind,
  PipelineStage,
  StageDecisionKind,
  StageRunState,
  StageSessionRole
} from './workstream-pipeline-types'
import type { Workstream } from './workstream-types'

export type StageOutcomeTransition = {
  applied: boolean
  openNextStageAfterStageId: string | null
  stopSessionIds: string[]
  withdrawOtherRunDecisions: boolean
  resetTimersForSessionId: string | null
  relaunchSessionId: string | null
  forwardAnswerToWorkerSessionId: string | null
  notifyOrchestratorText: string | null
  signals: PipelineSignalKind[]
}

const NO_TRANSITION: StageOutcomeTransition = {
  applied: false,
  openNextStageAfterStageId: null,
  stopSessionIds: [],
  withdrawOtherRunDecisions: false,
  resetTimersForSessionId: null,
  relaunchSessionId: null,
  forwardAnswerToWorkerSessionId: null,
  notifyOrchestratorText: null,
  signals: []
}

function emptyTransition(overrides: Partial<StageOutcomeTransition> = {}): StageOutcomeTransition {
  return {
    ...NO_TRANSITION,
    applied: true,
    ...overrides
  }
}

export function optionsForStageDecision(
  kind: StageDecisionKind,
  extra?: { flatOptions?: DecisionOption[] }
): DecisionOption[] {
  switch (kind) {
    case 'stage-approval':
      return [
        { id: 'approve', label: 'Approve' },
        { id: 'send-back', label: 'Send back' }
      ]
    case 'handoff-approval':
      return [
        { id: 'approve', label: 'Approve handoff' },
        { id: 'send-back', label: 'Send back' }
      ]
    case 'round-cap':
      return [
        { id: 'more-rounds', label: 'Allow 1 more round' },
        { id: 'accept', label: 'Accept as-is' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'attempts-exhausted':
      return [
        { id: 'keep-trying', label: 'Keep trying' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'check-errors':
      return [
        { id: 'retry', label: 'Retry check' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'relaunches-exhausted':
      return [
        { id: 'allow-more', label: 'Allow more relaunches' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'stage-skip':
      return [
        { id: 'skip', label: 'Skip stage' },
        { id: 'keep', label: 'Keep stage' }
      ]
    case 'cast-fallback':
      return (
        extra?.flatOptions ?? [
          { id: 'relax', label: 'Relax cast rule' },
          { id: 'stop', label: 'Stop pipeline' }
        ]
      )
    case 'missing-skill':
      return [
        { id: 'retry', label: 'Retry with skill' },
        { id: 'prompt-only', label: 'Run prompt-only' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'stuck-hard-limit':
      return [
        { id: 'continue', label: 'Continue session' },
        { id: 'relaunch', label: 'Relaunch fresh' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'unanswered-question':
      return extra?.flatOptions ? [...extra.flatOptions] : []
    case 'graph-approval':
      return [
        { id: 'approve', label: 'Approve graph' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'stage-stalled':
      return [
        { id: 'retry', label: 'Retry with revised plan' },
        { id: 'drop', label: 'Drop blocking task' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
  }
}

function endLiveSessionsInStage(stageState: StageRunState, at: string): string[] {
  const ids: string[] = []
  for (const session of stageState.sessions) {
    if (session.endedAt === null) {
      session.endedAt = at
      ids.push(session.sessionId)
    }
  }
  return ids
}

function liveSessionIdsForRun(draft: Workstream, at: string): string[] {
  const run = draft.pipelineRun
  if (!run) {
    return []
  }
  const ids: string[] = []
  for (const state of Object.values(run.stages)) {
    ids.push(...endLiveSessionsInStage(state, at))
  }
  return ids
}

function inferRoleForCastDecision(
  stage: PipelineStage,
  state: StageRunState,
  round: number | null
): StageSessionRole {
  if (stage.rounds?.mode === 'check-then-fix') {
    const targetRound = round ?? state.round
    const hasFailVerdict = state.verdicts.some(
      (verdict) => verdict.round === targetRound && verdict.status === 'fail'
    )
    return hasFailVerdict ? 'fix' : 'check'
  }
  return 'work'
}

function passStageInDraft(
  draft: Workstream,
  stage: PipelineStage,
  stageState: StageRunState,
  passedBy: 'approved' | 'accepted',
  at: string
): StageOutcomeTransition {
  stageState.status = 'passed'
  stageState.passedBy = passedBy
  stageState.finishedAt = at
  const stopSessionIds = endLiveSessionsInStage(stageState, at)
  draft.activity.push({
    at,
    kind: 'stage-passed',
    summary: `${stage.name} passed (${passedBy})`,
    subject: stage.id
  })
  return emptyTransition({
    openNextStageAfterStageId: stage.id,
    stopSessionIds,
    signals: ['stage-passed', 'stage-decision-settled']
  })
}

function returnStageToActive(stage: PipelineStage, stageState: StageRunState): void {
  stageState.status = stage.rounds ? 'in-round' : 'open'
  stageState.finishedAt = null
}

export function applyStageDecisionOutcome(
  draft: Workstream,
  decision: Decision,
  answer: { optionId: string | null; text: string | null },
  settledBy: DecisionSettler,
  at: string
): StageOutcomeTransition {
  const meta = decision.stage
  const run = draft.pipelineRun
  if (!meta || !run || run.id !== meta.pipelineRunId) {
    return NO_TRANSITION
  }

  const stage = run.definition.stages.find((candidate) => candidate.id === meta.stageId)
  const stageState = run.stages[meta.stageId]
  if (!stage || !stageState) {
    return NO_TRANSITION
  }

  run.updatedAt = at
  const optionId = answer.optionId

  if (optionId === 'stop') {
    run.status = 'stopped'
    return emptyTransition({
      stopSessionIds: liveSessionIdsForRun(draft, at),
      withdrawOtherRunDecisions: true,
      signals: ['pipeline-stopped', 'stage-decision-settled']
    })
  }

  if (optionId === 'skip') {
    stageState.status = 'skipped'
    stageState.skippedBy = settledBy
    stageState.skipReason = answer.text?.trim() || stageState.skipReason || decision.question
    stageState.finishedAt = at
    const stageLiveSessions = endLiveSessionsInStage(stageState, at)
    draft.activity.push({
      at,
      kind: 'stage-skipped',
      summary: `${stage.name} skipped by ${settledBy}`,
      subject: stage.id
    })
    return emptyTransition({
      openNextStageAfterStageId: stage.id,
      stopSessionIds: stageLiveSessions,
      signals: ['stage-skipped', 'stage-decision-settled']
    })
  }

  switch (meta.kind) {
    case 'stage-approval': {
      if (optionId === 'approve') {
        return passStageInDraft(draft, stage, stageState, 'approved', at)
      }
      returnStageToActive(stage, stageState)
      return emptyTransition({
        notifyOrchestratorText: answer.text ?? 'Stage approval was sent back for changes.',
        signals: ['stage-decision-settled']
      })
    }

    case 'handoff-approval': {
      if (optionId === 'approve') {
        return passStageInDraft(draft, stage, stageState, 'approved', at)
      }
      returnStageToActive(stage, stageState)
      return emptyTransition({
        notifyOrchestratorText: answer.text ?? 'Handoff was sent back for revisions.',
        signals: ['stage-decision-settled']
      })
    }

    case 'round-cap': {
      if (optionId === 'more-rounds') {
        stageState.extraRounds += 1
        stageState.status = 'in-round'
        stageState.finishedAt = null
        return emptyTransition({
          notifyOrchestratorText: answer.text ?? `Round cap increased by 1 for ${stage.name}.`,
          signals: ['stage-decision-settled']
        })
      }
      if (optionId === 'accept') {
        return passStageInDraft(draft, stage, stageState, 'accepted', at)
      }
      return emptyTransition({
        notifyOrchestratorText: answer.text,
        signals: ['stage-decision-settled']
      })
    }

    case 'attempts-exhausted': {
      if (optionId === 'keep-trying') {
        const increment = stage.gate.kind === 'evidence' ? stage.gate.attempts : 3
        stageState.extraAttempts += increment
        returnStageToActive(stage, stageState)
        return emptyTransition({
          notifyOrchestratorText:
            answer.text ?? `Granted ${increment} additional gate attempts for ${stage.name}.`,
          signals: ['stage-decision-settled']
        })
      }
      return emptyTransition({
        notifyOrchestratorText: answer.text,
        signals: ['stage-decision-settled']
      })
    }

    case 'check-errors': {
      if (optionId === 'retry') {
        stageState.consecutiveCheckErrors = 0
        returnStageToActive(stage, stageState)
        return emptyTransition({
          notifyOrchestratorText:
            answer.text ?? `Check error count reset for ${stage.name}; retry advance.`,
          signals: ['stage-decision-settled']
        })
      }
      return emptyTransition({
        notifyOrchestratorText: answer.text,
        signals: ['stage-decision-settled']
      })
    }

    case 'relaunches-exhausted': {
      if (optionId === 'allow-more') {
        const increment = Math.max(1, stage.limits.relaunches)
        stageState.extraRelaunches += increment
        returnStageToActive(stage, stageState)
        return emptyTransition({
          notifyOrchestratorText:
            answer.text ?? `Granted ${increment} additional relaunches for ${stage.name}.`,
          signals: ['stage-decision-settled']
        })
      }
      return emptyTransition({
        notifyOrchestratorText: answer.text,
        signals: ['stage-decision-settled']
      })
    }

    case 'stage-skip': {
      if (stageState.status === 'waiting-on-you') {
        returnStageToActive(stage, stageState)
      }
      return emptyTransition({
        notifyOrchestratorText:
          answer.text ?? `Skip request for ${stage.name} was declined; keep working on this stage.`,
        signals: ['stage-decision-settled']
      })
    }

    case 'cast-fallback': {
      const role = inferRoleForCastDecision(stage, stageState, meta.round)
      if (optionId === 'relax') {
        stageState.castOverrides[role] = {
          selector: { kind: 'relax' },
          decisionId: decision.id
        }
        return emptyTransition({
          notifyOrchestratorText: `Cast rule relaxed for ${stage.name} (${role}); retry launch.`,
          signals: ['stage-decision-settled']
        })
      }
      if (optionId && optionId.startsWith('allow:')) {
        const agent = optionId.slice('allow:'.length)
        if (isTuiAgent(agent)) {
          stageState.castOverrides[role] = {
            selector: { kind: 'agent', agent },
            decisionId: decision.id
          }
          return emptyTransition({
            notifyOrchestratorText: `Allowed ${agent} for ${stage.name} (${role}); retry launch.`,
            signals: ['stage-decision-settled']
          })
        }
      }
      return emptyTransition({
        notifyOrchestratorText: answer.text,
        signals: ['stage-decision-settled']
      })
    }

    case 'missing-skill': {
      if (optionId === 'prompt-only') {
        stageState.allowPromptOnly = true
        return emptyTransition({
          notifyOrchestratorText: `Prompt-only execution allowed for ${stage.name}; retry launch.`,
          signals: ['stage-decision-settled']
        })
      }
      if (optionId === 'retry') {
        return emptyTransition({
          notifyOrchestratorText: answer.text ?? `Retry launching ${stage.name} with its skill.`,
          signals: ['stage-decision-settled']
        })
      }
      return emptyTransition({
        notifyOrchestratorText: answer.text,
        signals: ['stage-decision-settled']
      })
    }

    case 'stuck-hard-limit': {
      if (optionId === 'continue') {
        return emptyTransition({
          resetTimersForSessionId: meta.sessionId,
          notifyOrchestratorText:
            answer.text ?? `Session continued past hard limit in ${stage.name}.`,
          signals: ['stage-decision-settled']
        })
      }
      if (optionId === 'relaunch') {
        return emptyTransition({
          stopSessionIds: meta.sessionId ? [meta.sessionId] : [],
          relaunchSessionId: meta.sessionId,
          notifyOrchestratorText:
            answer.text ?? `Stuck session stopped for relaunch in ${stage.name}.`,
          signals: ['stage-decision-settled']
        })
      }
      return emptyTransition({
        notifyOrchestratorText: answer.text,
        signals: ['stage-decision-settled']
      })
    }

    case 'unanswered-question': {
      return emptyTransition({
        forwardAnswerToWorkerSessionId: meta.sessionId ?? decision.refs.workerSessionIds[0] ?? null,
        signals: ['stage-decision-settled']
      })
    }

    case 'graph-approval': {
      if (optionId === 'approve' && stageState.taskGraph) {
        stageState.taskGraph.approval = 'approved'
      }
      return emptyTransition({
        notifyOrchestratorText: answer.text,
        signals: ['stage-decision-settled']
      })
    }

    case 'stage-stalled': {
      return emptyTransition({
        notifyOrchestratorText: answer.text,
        signals: ['stage-decision-settled']
      })
    }
  }
}
