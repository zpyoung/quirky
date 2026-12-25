import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import type { HandoffManifest } from '@quirky/plugin-sdk/handoff'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageHandoff, stageSide } from '../domain/stage-sides'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import type { DefinitionLibrary } from '../library/definition-library'
import type { SuppliedResource } from '../replay/run-evidence'
import { attemptKey as startKey } from '../replay/stage-records'
import {
  resolveStageCast,
  type EnabledAgentDescriptor,
  type SkillAvailabilityLookup
} from './cast-resolver'
import { HIDDEN_REPORT_ID, reportKey, savedReportId, startsReviewer } from './reviewer-report-id'
import type {
  PipelineRunRecord,
  StageDecisionKind,
  StageRunState,
  StageSessionRole
} from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { fileStageDecision } from './stage-decision-filing'
import {
  createStageHandoff,
  handoffPausedBody,
  resolveStageHandoff,
  type StageHandoffSources
} from './stage-handoff'
import { undeliveredSteering } from './stage-handoff-items'
import { earlierSessions } from './stage-handoff-rule'

type StageLaunchDeps = {
  runs: PipelineRunStore
  library: DefinitionLibrary
  scope: WorkstreamsScopePort
  gates: GateExecutionPorts
  handoffs: StageHandoffSources
  nowIso: () => string
}

type StageLaunchInput = {
  memberKey: string
  role: StageSessionRole
  operationId: string
  enabledAgents: readonly EnabledAgentDescriptor[]
  skillAvailability?: SkillAvailabilityLookup | null
  promptOverride?: string
  relaunchOf?: string | null
  /** Inputs already in the prompt; recorded with the revision the worker was given. */
  resources?: readonly SuppliedResource[]
  /** The stage's last session is still open, so its handoff policy may leave it to go on. */
  canKeepSession?: boolean
}

export type StageLaunchResult =
  | { status: 'started'; sessionId: string }
  | { status: 'decision-filed'; decisionId: string }
  | { status: 'kept' }

export async function launchStageWorkerForRun(
  deps: StageLaunchDeps,
  projectKey: string,
  initial: PipelineRunRecord,
  stage: PipelineStage,
  input: StageLaunchInput
): Promise<StageLaunchResult> {
  if (initial.currentStageId !== stage.id || !initial.lease) {
    throw new Error('stage_not_current')
  }
  const fetched = await deps.scope.get(projectKey, initial.scopeId).catch((error: unknown) => {
    throw new Error(`scope_unreachable:${error instanceof Error ? error.message : String(error)}`)
  })
  if (!fetched.found || fetched.snapshot.lifecycleEpoch !== initial.scopeEpoch) {
    throw new Error('stale_scope_epoch')
  }
  // starting an agent ends the run's earlier one, so never start one for a run that has moved.
  let run = deps.runs.getRun(projectKey, initial.runId)
  if (
    run?.status !== 'running' ||
    run.currentStageId !== stage.id ||
    run.revision !== initial.revision ||
    !run.lease
  ) {
    throw new Error('stale_run_revision')
  }
  const { lease } = run
  const stageState = run.stages[stage.id]!
  const member = fetched.snapshot.members.find((m) => m.memberKey === input.memberKey)
  if (!member) {
    throw new Error('member_not_in_scope')
  }

  const { cast: roundCast, skill: stageSkill, continueSession } = stageSide(stage, input.role)
  const handoff = await planHandoff(deps, run, stage, member, input)
  if (handoff === 'kept') {
    return { status: 'kept' }
  }
  if (handoff && 'decisionId' in handoff) {
    return { status: 'decision-filed', decisionId: handoff.decisionId }
  }

  const cast = resolveStageCast({
    cast: roundCast,
    override: stageState.castOverrides.at(-1) ?? null,
    role: input.role,
    stageSkill,
    allowPromptOnly: stageState.allowPromptOnly,
    isRemoteMember: member.remote,
    authorFamilies: run.authorFamiliesByMember[member.memberKey] ?? [],
    enabledAgents: input.enabledAgents,
    tierOverrides: deps.library.getTierOverrides(projectKey),
    skillAvailability: input.skillAvailability
  })

  if (!cast.ok) {
    const kind: StageDecisionKind =
      cast.kind === 'missing-skill' ? 'missing-skill' : 'cast-fallback'
    const decisionId = await fileLaunchDecision(
      deps,
      run,
      stage,
      kind,
      cast.kind === 'missing-skill'
        ? `Skill "${cast.skill}" is unavailable on this host.`
        : 'No enabled agent satisfied stage cast rules.',
      []
    )
    return { status: 'decision-filed', decisionId }
  }

  const prompt = handoff?.text ?? stageInstructions(stage, input)
  const skill = stageState.allowPromptOnly ? null : stageSkill
  // A start repeated from an older version keeps its text, which has no place for a report ID.
  const reportId =
    startsReviewer(stage, input.role) && prompt.includes(HIDDEN_REPORT_ID)
      ? savedReportId(deps.runs, run, input.operationId, deps.nowIso())
      : null
  const reporting = reportId ? { reportKey: reportKey(reportId) } : {}
  const { replay } = deps.runs
  // what judged the work this agent is about to change must not decide its hand-over.
  const revisesJudgedWork =
    run.oneOff !== null &&
    input.role !== 'check' &&
    [...stageState.verdicts, ...stageState.gateResults].some(
      (entry) => entry.round === stageState.round
    )
  const round = (handoff?.round ?? stageState.round) + (revisesJudgedWork ? 1 : 0)
  const worker = {
    operationId: input.operationId,
    member,
    round,
    role: input.role,
    cast,
    skill,
    prompt,
    continueRequested: continueSession ?? stage.continueSession,
    relaunchOf: input.relaunchOf ?? null,
    checkpoint:
      handoff?.workspace ??
      (replay.keepsContent(projectKey) ? await readWorkspace(deps, run, member) : null),
    resources: [...(handoff?.resources ?? []), ...(input.resources ?? [])],
    ...(handoff ? { handoff: handoff.manifest } : {})
  }
  const start =
    handoff?.start ??
    (stageState.startingHandoff && {
      id: startKey(run.runId, input.operationId),
      attempt: stageState.attempts + 1,
      steering: []
    })
  const askedBefore = start !== undefined && start === stageState.startingHandoff
  if (start) {
    // Saved before the start: from here on, the session this replaces can't report a result.
    run = updateStage(deps, run, stage, (state) => {
      state.startingHandoff = { ...start, ...reporting }
      state.round = handoff?.round ?? state.round
    })
  }
  const expectedRevision = run.revision
  const attemptKey = replay.recordAttempt(run, stage, worker, deps.nowIso())
  const started = await deps.scope.startWorker(projectKey, {
    operationId: input.operationId,
    leaseId: lease.leaseId,
    token: lease.token,
    scopeId: run.scopeId,
    expectedEpoch: run.scopeEpoch,
    expectedMembershipRevision: run.membershipRevision,
    memberKey: member.memberKey,
    hostId: member.hostId,
    role: input.role,
    agent: cast.agent,
    model: cast.model,
    effort: cast.effort,
    skill,
    prompt: reportId ? prompt.replaceAll(HIDDEN_REPORT_ID, reportId) : prompt,
    interactive: stage.interactive
  })
  if (started.status !== 'started') {
    // an earlier ask may still have started one, so only a first refusal frees the text
    if (!askedBefore && start?.unanswered) {
      run = updateStage(deps, run, stage, (state) => {
        delete state.startingHandoff?.unanswered
      })
    }
    replay.recordRefusedLaunch(run, stage, worker, attemptKey, started.code, deps.nowIso())
    throw new Error(`worker_start_refused:${started.code}: ${started.reason}`)
  }

  const fresh = deps.runs.getRun(projectKey, run.runId)
  if (
    !fresh ||
    fresh.status !== 'running' ||
    fresh.revision !== expectedRevision ||
    fresh.currentStageId !== stage.id
  ) {
    throw new Error('stale_run_revision')
  }
  const freshStage = fresh.stages[stage.id]!
  delete freshStage.startingHandoff?.unanswered
  freshStage.sessions.push({
    sessionId: started.sessionId,
    role: input.role,
    memberKey: member.memberKey,
    hostId: member.hostId,
    surface: started.surface,
    agent: started.agent,
    model: started.model,
    family: cast.family,
    castReason: cast.reason,
    round: stage.rounds ? round : null,
    attempt: start?.attempt ?? freshStage.attempts + 1,
    relaunchOf: input.relaunchOf ?? null,
    taintedAsAuthor: false,
    startedAt: started.startedAt,
    endedAt: null,
    outcome: 'running',
    attemptKey,
    ...reporting,
    ...(handoff
      ? {
          handoff: {
            id: handoff.manifest.id,
            policy: handoff.manifest.policy,
            steering: handoff.start.steering
          }
        }
      : {})
  })
  if (handoff && input.relaunchOf) {
    freshStage.relaunches += 1
  }
  freshStage.round = round
  if (fresh.oneOff && input.role !== 'check' && freshStage.declaredTest) {
    // an earlier agent chose this test, so it must not decide what this one makes.
    freshStage.declaredTest = null
    freshStage.lockedTest = null
  }
  if (input.role === 'work' || input.role === 'fix') {
    if (!fresh.authorSessionIds.includes(started.sessionId)) {
      fresh.authorSessionIds.push(started.sessionId)
    }
    const famList = fresh.authorFamiliesByMember[member.memberKey] ?? []
    if (!famList.includes(cast.family)) {
      famList.push(cast.family)
      fresh.authorFamiliesByMember[member.memberKey] = famList
    }
  }
  fresh.revision += 1
  fresh.updatedAt = deps.nowIso()
  deps.runs.commitRun(fresh, expectedRevision)
  return { status: 'started', sessionId: started.sessionId }
}

/** Reads the run again to save on: a session's end is recorded without raising the revision. */
function updateStage(
  { runs, nowIso }: StageLaunchDeps,
  { projectKey, runId, revision }: PipelineRunRecord,
  stage: PipelineStage,
  change: (state: StageRunState) => void
): PipelineRunRecord {
  const run = runs.getRun(projectKey, runId)
  const state = run?.stages[stage.id]
  if (!run || !state) {
    throw new Error('stale_run_revision')
  }
  change(state)
  run.revision = revision + 1
  run.updatedAt = nowIso()
  return runs.commitRun(run, revision)
}

/** Asks only about a run that hasn't moved, so a card can't discard a check that has started. */
function fileLaunchDecision(
  { runs, scope, nowIso }: StageLaunchDeps,
  run: PipelineRunRecord,
  stage: PipelineStage,
  kind: StageDecisionKind,
  body: string,
  degradedReasons: string[]
): Promise<string> {
  if (runs.getRun(run.projectKey, run.runId)?.revision !== run.revision) {
    throw new Error('stale_run_revision')
  }
  return fileStageDecision(runs, scope, run, stage, kind, body, degradedReasons, nowIso())
}

function stageInstructions(stage: PipelineStage, input: StageLaunchInput): string {
  const instructions = input.promptOverride ?? stage.prompt ?? `Execute stage ${stage.name}`
  return !startsReviewer(stage, input.role) || instructions.includes(HIDDEN_REPORT_ID)
    ? instructions
    : `${instructions}\n\nWhen you record your verdict with stage_verdict, add "handoffId":"${HIDDEN_REPORT_ID}" to its input.`
}

function readWorkspace(deps: StageLaunchDeps, run: PipelineRunRecord, member: ScopeMember) {
  return scopeGateExecution(run, deps.gates).readWorkspaceState({
    projectKey: run.projectKey,
    workspaceId: member.workspaceId,
    hostId: member.hostId
  })
}

type PlannedHandoff = {
  manifest: HandoffManifest
  text: string
  workspace: ExecutionSnapshotStateResult
  resources: SuppliedResource[]
  round: number
  start: NonNullable<StageRunState['startingHandoff']>
}

/** Null for a stage without a handoff, which starts sessions as it always did. */
async function planHandoff(
  deps: StageLaunchDeps,
  run: PipelineRunRecord,
  stage: PipelineStage,
  member: ScopeMember,
  input: StageLaunchInput
): Promise<PlannedHandoff | { decisionId: string } | 'kept' | null> {
  const config = stageHandoff(stage, input.role)
  if (!config) {
    return null
  }
  const state = run.stages[stage.id]!
  const start = { run, stage, state, member, side: input.role, config }
  const resolution = await resolveStageHandoff(start, input.canKeepSession === true, deps.handoffs)
  if (resolution.status === 'ready' && resolution.effective === 'continue') {
    const { requested, reason } = resolution
    updateStage(deps, run, stage, (current) => {
      current.keptSession = { attempts: current.attempts, requested, reason }
    })
    return 'kept'
  }
  const file = async (kind: StageDecisionKind, body: string, reasons: string[]) => ({
    decisionId: await fileLaunchDecision(deps, run, stage, kind, body, reasons)
  })
  if (input.relaunchOf && state.relaunches >= stage.limits.relaunches + state.extraRelaunches) {
    return file(
      'relaunches-exhausted',
      `The agent on ${stage.name} ended before handing it over, and has been replaced ${state.relaunches} time(s).`,
      []
    )
  }
  const id = startKey(run.runId, input.operationId)
  const interrupted =
    state.startingHandoff?.id === id && state.startingHandoff.unanswered
      ? state.startingHandoff
      : null
  // An interrupted start may already have reached the agent, so it can't take in newer answers.
  const steering = undeliveredSteering(state, member.memberKey, input.role).filter(
    ({ decisionId }) => !interrupted || interrupted.steering.includes(decisionId)
  )
  const workspace = await readWorkspace(deps, run, member)
  const handoff = await createStageHandoff(
    {
      ...start,
      id,
      resolution,
      instructions: stageInstructions(stage, input),
      steering,
      workspace,
      cost: deps.runs.history.getRunDetail(run.projectKey, run.runId)?.run.cost,
      nowMs: Date.parse(deps.nowIso())
    },
    deps.handoffs
  )
  if (handoff.status === 'paused') {
    return handoff.reason === 'allowance_spent'
      ? file(
          'attempts-exhausted',
          `Stage failed verification after ${state.attempts} attempt(s).`,
          []
        )
      : file('handoff-paused', handoffPausedBody(stage, config, handoff), [handoff.reason])
  }
  const { manifest, text } = interrupted?.unanswered ?? handoff
  return {
    manifest,
    text,
    workspace,
    resources: manifest.inputs.flatMap(({ kind, source, digest }): SuppliedResource[] =>
      kind === 'resource' && source?.revision
        ? [
            {
              source: { provider: source.provider, id: source.id },
              role: 'approved-input',
              revision: source.revision,
              range: null,
              manifestDigest: digest,
              content: { state: 'held-by-provider', id: source.id, digest }
            }
          ]
        : []
    ),
    round:
      stage.rounds && input.role === 'check'
        ? Math.max(state.round, earlierSessions(state, member.memberKey, 'check').length)
        : state.round,
    start: interrupted ?? {
      id,
      attempt: state.attempts + 1,
      steering: steering.map(({ decisionId }) => decisionId),
      unanswered: { manifest, text }
    }
  }
}
