import type { Context } from '@quirky/plugin-sdk'
import { stageAdviceSummary } from './engine/stage-referee'
import type { PipelineRunRecord } from './engine/run-state'
import { runOutputs } from './history/captured-records'
import type { RunDetail, RunStageDetail } from './history/run-history'
import { withStageCompletions } from './history/stage-completion'
import { redactDiagnostic } from './history/usage-cost-rollup'
import { oneOffLaunchState } from './one-off/one-off-launch-state'
import { recheckSummary } from './replay/recheck-records'
import type { OpenedPluginContext } from './worker-providers'
import { panelStopBlock, readRunRecovery, type RunRecoveryMemory } from './worker-run-recovery'

type LiveStageState = PipelineRunRecord['stages'][string]

function gateLabel(gate: { kind: string; check?: string } | undefined): string | undefined {
  if (!gate) {
    return undefined
  }
  return gate.kind === 'evidence' && gate.check ? `evidence · ${gate.check}` : gate.kind
}

function bounded(text: string | null | undefined, max = 2000): string | undefined {
  const trimmed = text?.trim()
  return trimmed ? redactDiagnostic(trimmed, max) : undefined
}

function liveVerdicts(state: LiveStageState | undefined) {
  return (state?.verdicts ?? []).map((verdict) => ({
    memberKey: verdict.memberKey,
    status: verdict.status,
    round: verdict.round,
    ...(verdict.attempt === undefined ? {} : { attempt: verdict.attempt }),
    summary: redactDiagnostic(verdict.summary),
    bySessionId: verdict.bySessionId,
    relayed: verdict.relayed,
    at: verdict.at,
    findingCount: verdict.findingKeys.length
  }))
}

function mergeSessionCast(
  state: LiveStageState | undefined,
  session: {
    sessionId: string
    castReason?: string
    surface?: string
    taintedAsAuthor?: boolean
    endedAt?: string | null
  }
) {
  const live = (state?.sessions ?? []).find(
    (candidate) => candidate.sessionId === session.sessionId
  )
  return {
    ...session,
    ...(live?.castReason ? { castReason: redactDiagnostic(live.castReason, 512) } : {}),
    ...(live?.surface ? { surface: live.surface } : {}),
    ...(live?.taintedAsAuthor ? { taintedAsAuthor: true } : {}),
    ...(live ? { endedAt: live.endedAt } : {})
  }
}

function mergeDecisions(
  state: LiveStageState | undefined,
  decision: { id: string; reply?: string; settledAt?: string; question?: string }
) {
  const live = (state?.decisions ?? []).find((candidate) => candidate.decisionId === decision.id)
  const filing = state?.filing
  const question =
    filing && live && filing.decision.correlationId === live.correlationId
      ? bounded(filing.title, 512)
      : undefined
  return {
    ...decision,
    ...(live?.reply ? { reply: bounded(live.reply, 1000) } : {}),
    ...(live?.settledAt ? { settledAt: live.settledAt } : {}),
    ...(question ? { question } : {})
  }
}

/**
 * Live-run facts the history page alone cannot show, merged onto its stages.
 * Pure so tests can pin the merge without a host. History-only runs keep
 * exactly the fields they had. A session the live run still binds with no
 * end keeps `endedAt: null`, which is how the panel knows to offer it.
 */
export function enrichRunDetailWithLiveState<
  D extends {
    run: { runId: string }
    stages: {
      stageId: string
      name: string
      status: string
      sessions: { sessionId: string }[]
      decisions: { id: string }[]
    }[]
  }
>(detail: D | null, run: PipelineRunRecord | null) {
  if (!detail) {
    return null
  }
  const definitionById = new Map((run?.definition.stages ?? []).map((stage) => [stage.id, stage]))
  let previousHandoff: { stageName: string; note: string } | undefined
  const stages = detail.stages.map((stage) => {
    const definition = definitionById.get(stage.stageId)
    const state = run?.stages[stage.stageId]
    const ownNote = bounded(state?.handoffNote)
    const enriched = {
      ...stage,
      ...(definition?.gate ? { gateLabel: gateLabel(definition.gate) } : {}),
      ...(definition?.required ? { required: true } : {}),
      ...(definition?.interactive ? { interactive: true } : {}),
      ...(definition?.skill ? { skill: definition.skill } : {}),
      ...(definition?.rounds
        ? {
            roundsMode: definition.rounds.mode,
            roundsMax: definition.rounds.max + (state?.extraRounds ?? 0)
          }
        : {}),
      ...(state?.relaunches ? { relaunches: state.relaunches } : {}),
      ...(state?.reproTestModifiedByFix ? { reproTestModifiedByFix: true } : {}),
      ...(ownNote ? { handoffNote: ownNote } : {}),
      ...(previousHandoff ? { previousHandoff } : {}),
      ...(state?.outputs && Object.keys(state.outputs).length > 0
        ? {
            declaredOutputs: Object.entries(state.outputs).map(([key, path]) => ({
              key,
              path: redactDiagnostic(path, 512)
            }))
          }
        : {}),
      ...(state?.verdicts?.length ? { verdicts: liveVerdicts(state) } : {}),
      sessions: stage.sessions.map((session) => mergeSessionCast(state, session)),
      decisions: stage.decisions.map((decision) => mergeDecisions(state, decision))
    }
    if (ownNote && state?.status !== 'skipped') {
      previousHandoff = { stageName: stage.name, note: ownNote }
    }
    return enriched
  })
  const advance =
    run?.status === 'running' && run.currentStageId
      ? { stageId: run.currentStageId, expectedRevision: run.revision }
      : null
  const goal = bounded(run?.oneOff?.goal)
  return {
    ...detail,
    stages,
    ...(advance ? { advance } : {}),
    ...(goal ? { goal } : {}),
    ...(run?.oneOff?.prUrl ? { prUrl: run.oneOff.prUrl } : {})
  }
}

/** All that Run History shows of one run. */
export async function readRunDetailPanel(
  context: Context,
  { history, runs }: OpenedPluginContext,
  projectKey: string,
  runId: string,
  memory: RunRecoveryMemory
) {
  const { run, wait, recovery } = await readRunRecovery(
    context,
    runs,
    projectKey,
    runId,
    memory,
    'panel'
  )
  const completed = withStageCompletions<RunStageDetail, RunDetail>(
    history.getRunDetail(projectKey, runId),
    run
  )
  const detail = completed ? enrichRunDetailWithLiveState(completed, run) : null
  return (
    detail && {
      ...detail,
      launch: oneOffLaunchState(runs, run),
      handoffs: runs.replay.handoffs(projectKey, runId),
      ...(run ? { outputs: runOutputs(run) } : {}),
      ...(run && recheckSummary(run, () => runs.replay.ledger.records(projectKey, runId))),
      wait,
      recovery,
      stopBlock: panelStopBlock(context),
      stages: detail.stages.map((stage) => ({
        ...stage,
        advice: stageAdviceSummary(run, stage.stageId)
      }))
    }
  )
}
