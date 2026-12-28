import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import type { HandoffManifest } from '@quirky/plugin-sdk/handoff'
import { scopeStartWorkerParams, type ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageHandoff, stageSide, stageUsesHandoffs } from '../domain/stage-sides'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import type { DefinitionLibrary } from '../library/definition-library'
import type { SuppliedResource, WorkerAttempt } from '../replay/run-evidence'
import { attemptKey } from '../replay/stage-records'
import {
  resolveStageCast,
  type EnabledAgentDescriptor,
  type SkillAvailabilityLookup
} from './cast-resolver'
import { givesReportId, hasReportIdPlace, HIDDEN_REPORT_ID } from './reviewer-report-id'
import type {
  PipelineRunRecord,
  StageDecisionKind,
  StageDecisionRecord,
  StageSessionRole
} from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { stageBriefSchema } from './stage-brief-limit'
import { stageCandidates, type ReadStageCatalog } from './stage-catalog'
import { fileStageDecision, type DecisionBinding } from './stage-decision-filing'
import {
  createStageHandoff,
  handoffPausedBody,
  resolveStageHandoff,
  type StageHandoffSources
} from './stage-handoff'
import { undeliveredAnswers } from './stage-handoff-items'
import {
  launchRound,
  STAGE_LAUNCH,
  stageLaunchIdentity,
  type StageLaunchIntent
} from './stage-launch-intent'
import { wasRoundJudged } from './unconfirmed-start'

export type StageLaunchDeps = {
  runs: PipelineRunStore
  library: DefinitionLibrary
  scope: WorkstreamsScopePort
  gates: GateExecutionPorts
  handoffs: StageHandoffSources
  readCatalog?: ReadStageCatalog
  nowIso: () => string
}

export type StageLaunchInput = {
  memberKey: string
  role: StageSessionRole
  operationId: string
  enabledAgents?: readonly EnabledAgentDescriptor[]
  skillAvailability?: SkillAvailabilityLookup | null
  promptOverride?: string
  relaunchOf?: string | null
  /** Inputs already in the prompt; recorded with the revision the worker was given. */
  resources?: readonly SuppliedResource[]
  /** The stage's last session is still open, so its handoff policy may leave it to go on. */
  canKeepSession?: boolean
}

export type FiledLaunchDecision = { status: 'decision-filed'; decisionId: string }
type NotLaunched = FiledLaunchDecision | { status: 'kept' }

type PreparedLaunch = {
  status: 'ready'
  intent: StageLaunchIntent
  attempt: WorkerAttempt
  /** The owner's answers this agent is given, on a stage that passes each one on once. */
  steering: string[]
}

type LaunchPrompt = {
  text: string
  manifest?: HandoffManifest
  checkpoint: ExecutionSnapshotStateResult | null
}

export function readMemberWorkspace(
  { gates }: Pick<StageLaunchDeps, 'gates'>,
  run: PipelineRunRecord,
  member: ScopeMember
): Promise<ExecutionSnapshotStateResult> {
  return scopeGateExecution(run, gates).readWorkspaceState({
    projectKey: run.projectKey,
    workspaceId: member.workspaceId,
    hostId: member.hostId
  })
}

/** The run as it is saved now, unless it has moved since `seen` was read. */
export function unmovedRun(
  runs: PipelineRunStore,
  seen: PipelineRunRecord,
  stage: PipelineStage
): PipelineRunRecord {
  const latest = runs.getRun(seen.projectKey, seen.runId)
  if (
    latest?.status !== 'running' ||
    latest.currentStageId !== stage.id ||
    latest.revision !== seen.revision
  ) {
    throw new Error('stale_run_revision')
  }
  return latest
}

/** Asks only about a run that hasn't moved, so a card can't discard a check that has started. */
export async function fileLaunchDecision(
  { runs, scope, nowIso }: Pick<StageLaunchDeps, 'runs' | 'scope' | 'nowIso'>,
  seen: PipelineRunRecord,
  stage: PipelineStage,
  kind: StageDecisionKind,
  body: string,
  degradedReasons: string[],
  binding?: DecisionBinding
): Promise<FiledLaunchDecision> {
  const run = unmovedRun(runs, seen, stage)
  const decisionId = await fileStageDecision(
    runs,
    scope,
    run,
    stage,
    kind,
    body,
    degradedReasons,
    nowIso(),
    binding
  )
  return { status: 'decision-filed', decisionId }
}

/** What a new launch asks for, or why none is made. */
export async function prepareStageLaunch(
  deps: StageLaunchDeps,
  run: PipelineRunRecord,
  stage: PipelineStage,
  input: StageLaunchInput,
  member: ScopeMember,
  checkpoint: ExecutionSnapshotStateResult | null
): Promise<PreparedLaunch | NotLaunched> {
  const { cast: roundCast, skill: stageSkill, continueSession } = stageSide(stage, input.role)
  const state = run.stages[stage.id]!
  const usesHandoffs = stageUsesHandoffs(stage)
  if (input.relaunchOf && state.relaunches >= stage.limits.relaunches + state.extraRelaunches) {
    return fileLaunchDecision(
      deps,
      run,
      stage,
      'relaunches-exhausted',
      `The agent on ${stage.name} ended before handing it over, and has been replaced ${state.relaunches} time(s).`,
      []
    )
  }
  const steering = usesHandoffs ? undeliveredAnswers(state, member.memberKey, input.role) : []
  const handoff = await planHandoff(deps, run, stage, member, input, steering)
  if (handoff && 'status' in handoff) {
    return handoff
  }
  const { text, manifest, ...read } = handoff ?? {
    text: stageInstructions(run, stage, input),
    checkpoint
  }
  const catalog =
    input.enabledAgents || !deps.readCatalog
      ? null
      : await deps.readCatalog(
          run.projectKey,
          member.ownership === 'home' ? undefined : member.workspaceId,
          stageSkill
        )
  const candidates = input.enabledAgents
    ? { enabledAgents: input.enabledAgents, skillAvailability: input.skillAvailability }
    : stageCandidates(catalog, stageSkill)
  const pick = run.oneOff?.defaultAgent
  const cast = resolveStageCast({
    cast: roundCast ?? (pick ? { primary: { kind: 'agent', ...pick }, fallbacks: [] } : null),
    override: state.castOverrides.at(-1) ?? null,
    role: input.role,
    stageSkill,
    allowPromptOnly: state.allowPromptOnly,
    isRemoteMember: member.remote,
    authorFamilies: run.authorFamiliesByMember[member.memberKey] ?? [],
    enabledAgents: candidates.enabledAgents,
    tierOverrides: deps.library.getTierOverrides(run.projectKey),
    skillAvailability: candidates.skillAvailability
  })
  if (!cast.ok) {
    const isMissingSkill = cast.kind === 'missing-skill'
    return fileLaunchDecision(
      deps,
      run,
      stage,
      isMissingSkill ? 'missing-skill' : 'cast-fallback',
      isMissingSkill
        ? `Skill "${cast.skill}" is unavailable on this host.`
        : 'No enabled agent satisfied stage cast rules.',
      []
    )
  }

  // checked before it is saved, so a request the boundary would reject is never held as unanswered.
  const sendable = scopeStartWorkerParams
    .omit({ leaseId: true, token: true })
    .extend({ prompt: stageBriefSchema })
  const previous = run.definition.stages
    .slice(0, run.definition.stages.indexOf(stage))
    .findLast((s) => run.stages[s.id]?.status === 'passed')
  const prior =
    previous &&
    run.stages[previous.id]?.sessions.findLast(
      (binding) =>
        binding.memberKey === member.memberKey && !binding.endedAt && binding.role !== 'check'
    )
  const reuse =
    catalog?.canContinue &&
    !usesHandoffs &&
    !input.relaunchOf &&
    input.role !== 'check' &&
    (continueSession ?? stage.continueSession) &&
    prior &&
    prior.agent === cast.agent &&
    prior.model === cast.model &&
    prior.hostId === member.hostId &&
    prior.surface === 'chat'
      ? prior
      : null
  const instructions = []
  if (stageSkill && !state.allowPromptOnly) {
    instructions.push(`Use the installed skill ${stageSkill} for this stage.`)
  }
  if (!handoff) {
    if (previous) {
      const note = run.stages[previous.id]?.handoffNote
      if (note) {
        instructions.push(`Previous handoff (${previous.name}): ${note}`)
      }
    }
    for (const ref of stage.inputs) {
      const path = run.stages[ref.stageId]?.outputs[ref.output]
      instructions.push(`Input ${ref.stageId}.${ref.output}: ${path ?? 'not supplied'}`)
    }
  }
  if (stage.outputs.length) {
    instructions.push(
      `Required outputs: ${stage.outputs.map(({ key, path }) => `${key}=${path}`).join(', ')}`
    )
  }
  if (stage.handoffTemplate) {
    instructions.push(`Handoff format:\n${stage.handoffTemplate}`)
  }
  instructions.push(text)
  const parsed = sendable.safeParse({
    operationId: input.operationId,
    scopeId: run.scopeId,
    expectedEpoch: run.scopeEpoch,
    expectedMembershipRevision: run.membershipRevision,
    memberKey: member.memberKey,
    hostId: member.hostId,
    role: input.role,
    agent: cast.agent,
    model: cast.model,
    effort: cast.effort,
    skill: state.allowPromptOnly ? null : stageSkill,
    ...(reuse ? { continueSessionId: reuse.sessionId } : {}),
    prompt: instructions.join('\n\n'),
    interactive: stage.interactive
  })
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    refuseInvalidRequest(deps.runs, run, stage.id, input.operationId, issues)
  }
  const request = parsed.data
  const intent: StageLaunchIntent = {
    v: 1,
    identity: stageLaunchIdentity(request, {
      workspaceId: member.workspaceId,
      runId: run.runId,
      attempt: state.attempts + 1,
      leaseId: run.lease!.leaseId
    }),
    runId: run.runId,
    stageId: stage.id,
    attempts: state.attempts,
    round: state.round,
    // what judged the work this agent is about to change must not decide its hand-over.
    opensRound: run.oneOff !== null && input.role !== 'check' && wasRoundJudged(state),
    family: cast.family,
    castReason: cast.reason,
    relaunchOf: input.relaunchOf ?? null,
    ...(manifest ? { copies: approvedCopies(manifest) } : {}),
    request
  }
  return {
    status: 'ready',
    intent,
    steering: steering.map(({ decisionId }) => decisionId),
    attempt: {
      operationId: request.operationId,
      member,
      attempt: state.attempts + 1,
      round: launchRound(intent),
      role: input.role,
      cast,
      skill: request.skill ?? null,
      prompt: request.prompt,
      continueRequested: continueSession ?? stage.continueSession,
      relaunchOf: intent.relaunchOf,
      checkpoint: read.checkpoint,
      resources: [...(manifest ? approvedResources(manifest) : []), ...(input.resources ?? [])],
      ...(manifest ? { handoff: manifest } : {})
    }
  }
}

/** Nothing was sent, so this launch is proven never to have started. */
function refuseInvalidRequest(
  runs: PipelineRunStore,
  { projectKey, runId, stages }: PipelineRunRecord,
  stageId: string,
  operationId: string,
  issues: readonly string[]
): never {
  const reason = `The agent request is not valid. ${issues.join('; ')}`.slice(0, 512)
  const { attempts, round } = stages[stageId]!
  runs.beginEffect(projectKey, operationId, STAGE_LAUNCH, { v: 1, runId, stageId, attempts, round })
  runs.settleEffect(projectKey, {
    operationId,
    kind: STAGE_LAUNCH,
    status: 'failed',
    result: { code: 'invalid_request', reason }
  })
  throw new Error(`worker_start_refused:invalid_request: ${reason}`)
}

function stageInstructions(
  run: PipelineRunRecord,
  stage: PipelineStage,
  input: StageLaunchInput
): string {
  const instructions = input.promptOverride ?? stage.prompt ?? `Execute stage ${stage.name}`
  return !givesReportId(run, stage, input.role) || hasReportIdPlace(instructions)
    ? instructions
    : `${instructions}\n\nWhen you record your verdict with stage_verdict, add "handoffId":"${HIDDEN_REPORT_ID}" to its input.`
}

/** Null for a side without a handoff, which starts sessions as it always did. */
async function planHandoff(
  deps: StageLaunchDeps,
  run: PipelineRunRecord,
  stage: PipelineStage,
  member: ScopeMember,
  input: StageLaunchInput,
  steering: readonly StageDecisionRecord[]
): Promise<LaunchPrompt | NotLaunched | null> {
  const config = stageHandoff(stage, input.role)
  if (!config) {
    return null
  }
  const state = run.stages[stage.id]!
  const start = { run, stage, state, member, side: input.role, config }
  const resolution = await resolveStageHandoff(start, input.canKeepSession === true, deps.handoffs)
  if (resolution.status === 'ready' && resolution.effective === 'continue') {
    const { requested, reason } = resolution
    const latest = unmovedRun(deps.runs, run, stage)
    const { attempts } = state
    latest.stages[stage.id]!.keptSession = { attempts, requested, reason }
    latest.revision += 1
    latest.updatedAt = deps.nowIso()
    deps.runs.commitRun(latest, run.revision)
    return { status: 'kept' }
  }
  const workspace = await readMemberWorkspace(deps, run, member)
  const handoff = await createStageHandoff(
    {
      ...start,
      id: attemptKey(run.runId, input.operationId),
      resolution,
      instructions: stageInstructions(run, stage, input),
      steering,
      workspace,
      cost: deps.runs.history.getRunDetail(run.projectKey, run.runId)?.run.cost,
      nowMs: Date.parse(deps.nowIso())
    },
    deps.handoffs
  )
  if (handoff.status === 'ready') {
    return { manifest: handoff.manifest, text: handoff.text, checkpoint: workspace }
  }
  const [kind, body, reasons]: [StageDecisionKind, string, string[]] =
    handoff.reason === 'allowance_spent'
      ? ['attempts-exhausted', `Stage failed verification after ${state.attempts} attempt(s).`, []]
      : ['handoff-paused', handoffPausedBody(stage, handoff), [handoff.reason]]
  return fileLaunchDecision(deps, run, stage, kind, body, reasons)
}

function approvedCopies({ inputs }: HandoffManifest) {
  return inputs.flatMap(({ kind, source, digest }) =>
    kind === 'resource' && source?.revision
      ? [{ provider: source.provider, id: source.id, revision: source.revision, digest }]
      : []
  )
}

function approvedResources(manifest: HandoffManifest): SuppliedResource[] {
  return approvedCopies(manifest).map(({ provider, id, revision, digest }) => ({
    source: { provider, id },
    role: 'approved-input',
    revision,
    range: null,
    manifestDigest: digest,
    content: { state: 'held-by-provider', id, digest }
  }))
}
