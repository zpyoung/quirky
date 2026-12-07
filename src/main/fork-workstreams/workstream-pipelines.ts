import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  applyStageDecisionOutcome,
  optionsForStageDecision,
  type StageOutcomeTransition
} from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import { buildStageBrief } from '../../shared/fork-workstreams/pipeline-stage-brief'
import {
  effectiveAttempts,
  effectiveRelaunches,
  effectiveRoundCap,
  findingsSignature,
  resolveCastFromCandidates,
  type EnabledAgentDescriptor,
  type SkillAvailabilityLookup
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  CastOverride,
  GateRunIntent,
  MemberGateCheckResult,
  PeerMemberState,
  PipelineLibraryEntry,
  PipelineRun,
  PipelineSignalKind,
  PipelineStage,
  StageAdvanceResult,
  StageDecisionDegradedReason,
  StageDecisionKind,
  StageLaunchResult,
  StageRoundRecord,
  StageRunState,
  StageSessionBinding,
  StageSessionRole,
  StageStatus,
  StageView,
  WorkstreamPipelineApplyParams,
  WorkstreamPipelineSwitchParams,
  WorkstreamStageAdvanceParams,
  WorkstreamStageHandoffParams,
  WorkstreamStageLaunchParams,
  WorkstreamStageShowParams,
  WorkstreamStageSkipRequestParams,
  WorkstreamStageSkipRequestResult,
  WorkstreamStageVerdictParams
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { TuiAgent } from '../../shared/tui-agent'
import { isTuiAgent } from '../../shared/tui-agent-config'
import type {
  Decision,
  DecisionSettlement
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { PipelineLockedTests, sha256Hex } from './pipeline-locked-tests'
import type { PipelineGateRunner, ResolvedLocalWorkspace } from './pipeline-gate-runner'
import { reconcilePipelinesOnStart } from './pipeline-reconcile'
import {
  buildStageDecisionQuestion,
  createEmptyStageState,
  createPipelineRunRecord,
  defaultFileExists,
  defaultReadGitChangedFiles,
  defaultReadGitDiffNumstat,
  defaultReadGitDirty,
  defaultReadGitHead,
  defaultReadTreeFingerprint,
  defaultRunShellSkipCondition,
  evaluateStageSkipConditions,
  findCarriedOverLockedTests,
  findContinueSessionCandidate,
  findPriorLockedTest,
  findStageAndState,
  findUnfinishedEndedBinding,
  findUnsettledStageDecision,
  isLocalHostId,
  LIAISON_PIPELINE_SIGNAL_KINDS,
  resolveOutputAbsolutePath,
  resolveStageInputsContext,
  type PipelineCaller
} from './pipeline-stage-helpers'
import { authorFamilies, isAuthor } from './workstream-authorship'
import { withdrawDecisionsInDraft } from './workstream-decision-ledger-edits'
import type { UserAnswer } from './workstream-decision-records'
import type {
  WorkstreamPipelineDecisionParams,
  WorkstreamStageHooks
} from './workstream-decisions'
import { workstreamError } from './workstream-escalation-port'
import type { WorkstreamSignal } from './workstream-service-ports'

const EMPTY_TREE_STATUS_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const REMOTE_FINGERPRINT_RE = /^[^:]+:([0-9a-f]{64})$/

function isRemoteTreeFingerprintDirty(treeFingerprint: string): boolean {
  const match = REMOTE_FINGERPRINT_RE.exec(treeFingerprint)
  return match !== null && match[1] !== EMPTY_TREE_STATUS_SHA256
}
function extractHeadFromFingerprint(fingerprint: string | undefined): string | null {
  if (!fingerprint) {
    return null
  }
  const colonMatch = /^([^:]+):[0-9a-f]{64}$/.exec(fingerprint)
  if (colonMatch) {
    return colonMatch[1] === 'unborn' ? null : colonMatch[1]!
  }
  const pipeIndex = fingerprint.indexOf('|')
  if (pipeIndex > 0) {
    const head = fingerprint.slice(0, pipeIndex)
    return head === 'unborn' ? null : head
  }
  return null
}

function roundStartKey(runId: string, stageId: string, round: number): string {
  return `${runId}:${stageId}:${round}`
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
function createUlid(nowMs: number): string {
  let time = ''
  let remaining = nowMs
  for (let index = 0; index < 10; index += 1) {
    time = CROCKFORD.charAt(remaining % 32) + time
    remaining = Math.floor(remaining / 32)
  }
  const random = Array.from(randomBytes(16), (byte) => CROCKFORD.charAt(byte % 32)).join('')
  return `${time}${random}`
}

function isLiaisonPipelineSignal(kind: PipelineSignalKind): kind is keyof typeof LIAISON_PIPELINE_SIGNAL_KINDS {
  return Object.hasOwn(LIAISON_PIPELINE_SIGNAL_KINDS, kind)
}

export type PipelineEffect =
  | { kind: 'advance-after-stage'; stageId: string }
  | { kind: 'stop-sessions'; sessionIds: string[] }
  | {
      kind: 'retire-withdrawn'
      workstream: Workstream
      withdrawn: { askId: string | null; batchId: string | null }[]
    }
  | { kind: 'reset-timers'; sessionId: string }
  | { kind: 'relaunch-notice'; stageId: string; sessionId: string }
  | { kind: 'forward-worker-answer'; sessionId: string; answer: UserAnswer }
  | {
      kind: 'signal'
      signalKind: PipelineSignalKind
      subject: string
      summary: string
      toLiaison: boolean
    }

export type WorkstreamPipelinesDeps = {
  workstreams: {
    get(id: string): { workstream: Workstream }
    mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream>
    activeIds(): Promise<string[]>
    resolveId?: (id: string | undefined, caller: { agentSessionId: string | null }) => string
    resolveStageSessionWorkstreamId?: (sessionId: string) => string | null
  }
  pipelines: {
    get(id: string): Promise<PipelineLibraryEntry>
  }
  decisions: {
    fileForPipeline(
      workstreamId: string,
      params: WorkstreamPipelineDecisionParams
    ): Promise<{ decision: Decision }>
  }
  gateRunner: Pick<PipelineGateRunner, 'runGate' | 'lease'>
  signal(
    workstreamId: string,
    signal: WorkstreamSignal,
    target?: 'orchestrator' | 'liaison'
  ): void
  resolveLocalWorkspace: (
    workspaceKey: string
  ) => Promise<ResolvedLocalWorkspace | null> | ResolvedLocalWorkspace | null
  resolveAnchorRepoPath?: (repoId: string) => Promise<string | null> | string | null
  enabledAgents: () =>
    | readonly EnabledAgentDescriptor[]
    | Promise<readonly EnabledAgentDescriptor[]>
  tierOverrides?: () => GlobalSettings['pipelineTierOverrides'] | undefined
  skillAvailability: (args: {
    skill: string
    homePath: string
    memberPath: string | null
  }) => Promise<SkillAvailabilityLookup> | SkillAvailabilityLookup
  launchWorker: (args: {
    workstream: Workstream
    stage: PipelineStage
    role: StageSessionRole
    member: Member | null
    memberPath: string | null
    surface: 'chat' | 'terminal'
    agent: TuiAgent
    model: string | null
    effort: string | null
    brief: string
    readOnly: boolean
    interactive: boolean
    additionalDirectories: readonly string[]
  }) => Promise<{ sessionId: string }>
  sendTurn: (sessionId: string, text: string) => Promise<{ ok: boolean }>
  isSessionAlive: (sessionId: string) => boolean | Promise<boolean>
  stopSession: (sessionId: string) => Promise<void>
  userDataDir?: string
  readLockedTestSha?: (args: {
    workstreamId: string
    pipelineRunId: string
    stageId: string
  }) => Promise<string | null>
  readGitHead?: (directory: string) => Promise<string | null>
  readTreeFingerprint?: (directory: string) => Promise<string | null>
  readGitDirty?: (directory: string) => Promise<boolean | null>
  isMemberBusy?: (workspaceKey: string) => boolean | Promise<boolean>
  readGitDiffNumstat?: (directory: string, base: string) => Promise<number | null>
  readGitChangedFiles?: (directory: string, base: string) => Promise<string[] | null>
  runShellSkipCondition?: (args: {
    cwd: string
    command: string
    localMemberPaths: readonly string[]
    timeoutMs: number
  }) => Promise<number | null>
  readPeerMemberState?: (
    hostId: string,
    workspaceKey: string,
    base?: string
  ) => Promise<PeerMemberState | null>
  gitRestoreOverlay?: (directory: string, relPath: string) => Promise<void>
  gitRemoveTempWorktree?: (directory: string, tempWorktreePath: string) => Promise<void>
  gitWorktreePrune?: (directory: string) => Promise<void>
  fileExists?: (absPath: string) => Promise<boolean>
  retireWithdrawnAsks?: (
    workstream: Workstream,
    withdrawn: readonly { askId: string | null; batchId: string | null }[]
  ) => void | Promise<void>
  forwardWorkerAnswer?: (sessionId: string, answer: UserAnswer) => void | Promise<void>
  onTimersReset?: (workstreamId: string, sessionId: string) => void
  onSessionStopped?: (workstreamId: string, sessionId: string) => void
  now?: () => number
}

export class WorkstreamPipelines {
  private readonly inFlightAdvances = new Set<string>()
  private readonly roundStartHeadByRoundKey = new Map<string, Record<string, string>>()
  private readonly checkStartHeadBySession = new Map<string, Record<string, string>>()
  private readonly now: () => number
  private readonly readGitHead: (directory: string) => Promise<string | null>
  private readonly readTreeFingerprint: (directory: string) => Promise<string | null>
  private readonly readGitDirty: (directory: string) => Promise<boolean | null>
  private readonly readGitDiffNumstat: (directory: string, base: string) => Promise<number | null>
  private readonly readGitChangedFiles: (directory: string, base: string) => Promise<string[] | null>
  private readonly runShellSkipCondition: (args: {
    cwd: string
    command: string
    localMemberPaths: readonly string[]
    timeoutMs: number
  }) => Promise<number | null>
  private readonly fileExists: (absPath: string) => Promise<boolean>

  constructor(private readonly deps: WorkstreamPipelinesDeps) {
    this.now = deps.now ?? Date.now
    this.readGitHead = deps.readGitHead ?? defaultReadGitHead
    this.readGitDirty = deps.readGitDirty ?? defaultReadGitDirty
    this.readTreeFingerprint = deps.readTreeFingerprint ?? defaultReadTreeFingerprint
    this.readGitDiffNumstat = deps.readGitDiffNumstat ?? defaultReadGitDiffNumstat
    this.readGitChangedFiles = deps.readGitChangedFiles ?? defaultReadGitChangedFiles
    this.runShellSkipCondition = deps.runShellSkipCondition ?? defaultRunShellSkipCondition
    this.fileExists = deps.fileExists ?? defaultFileExists
  }

  async start(): Promise<void> {
    await reconcilePipelinesOnStart({
      workstreams: this.deps.workstreams,
      resolveLocalWorkspace: this.deps.resolveLocalWorkspace,
      stopSession: this.deps.stopSession,
      filePipelineDecision: (workstreamId, params) =>
        this.deps.decisions.fileForPipeline(workstreamId, params),
      advanceAfterStage: (workstreamId, stageId) =>
        this.advanceAfterStage(workstreamId, stageId),
      gitRestoreOverlay: this.deps.gitRestoreOverlay,
      gitRemoveTempWorktree: this.deps.gitRemoveTempWorktree,
      gitWorktreePrune: this.deps.gitWorktreePrune,
      onSessionStopped: this.deps.onSessionStopped,
      now: this.now
    })
  }

  async apply(
    id: string,
    params: Omit<WorkstreamPipelineApplyParams, 'id'>,
    caller: PipelineCaller
  ): Promise<Workstream> {
    if (caller.userTransport !== true) {
      throw workstreamError('caller_not_allowed', 'Only the user can apply a pipeline.')
    }
    const entry = await this.requireValidPipeline(params.pipelineId)
    const definition = entry.definition!
    const startStageId = params.startStageId ?? definition.stages[0]?.id
    if (!startStageId || !definition.stages.some((stage) => stage.id === startStageId)) {
      throw workstreamError('stage_not_found', `Stage "${startStageId ?? ''}" not found.`)
    }

    const { workstream: current } = this.deps.workstreams.get(id)
    if (current.archivedAt !== null) {
      throw workstreamError('workstream_archived', 'This workstream is archived.')
    }
    if (current.pipelineRun) {
      throw workstreamError(
        'pipeline_already_exists',
        'A pipeline is already applied; use pipelineSwitch to switch.'
      )
    }

    const at = new Date(this.now()).toISOString()
    const runId = `prun_${createUlid(this.now())}`
    const run = createPipelineRunRecord({
      runId,
      definition,
      startStageId,
      oldRun: null,
      at,
      isSwitch: false
    })

    const updated = await this.deps.workstreams.mutate(id, (draft) => {
      if (draft.pipelineRun) {
        throw workstreamError(
          'pipeline_already_exists',
          'A pipeline is already applied; use pipelineSwitch to switch.'
        )
      }
      draft.pipelineRun = run
      draft.activity.push({
        at,
        kind: 'pipeline-applied',
        summary: `Applied pipeline "${definition.name}" starting at ${startStageId}`,
        subject: run.id
      })
    })

    const startStage = definition.stages.find((stage) => stage.id === startStageId)!
    const context = resolveStageInputsContext(run, startStage)
    const missingNote =
      context.missingInputs.length > 0
        ? ` (missing inputs: ${context.missingInputs.join(', ')})`
        : ''
    const summary = `Applied pipeline "${definition.name}" starting at ${startStage.name}${missingNote}`
    this.emitSignal(id, 'pipeline-applied', run.id, summary, true)

    await this.openStage(id, startStageId)
    return this.deps.workstreams.get(id).workstream ?? updated
  }

  async switchPipeline(
    id: string,
    params: Omit<WorkstreamPipelineSwitchParams, 'id'>,
    caller: PipelineCaller
  ): Promise<Workstream> {
    if (caller.userTransport !== true) {
      throw workstreamError('caller_not_allowed', 'Only the user can switch pipelines.')
    }
    const entry = await this.requireValidPipeline(params.pipelineId)
    const definition = entry.definition!
    const startStage = definition.stages.find((stage) => stage.id === params.startStageId)
    if (!startStage) {
      throw workstreamError('stage_not_found', `Stage "${params.startStageId}" not found.`)
    }

    const { workstream: current } = this.deps.workstreams.get(id)
    if (current.archivedAt !== null) {
      throw workstreamError('workstream_archived', 'This workstream is archived.')
    }

    const at = new Date(this.now()).toISOString()
    const runId = `prun_${createUlid(this.now())}`
    const carriedLocked = findCarriedOverLockedTests(
      current.pipelineRun ?? null,
      definition,
      params.startStageId
    )
    if (this.deps.userDataDir && current.pipelineRun && carriedLocked.length > 0) {
      const lockedTests = new PipelineLockedTests(this.deps.userDataDir)
      for (const item of carriedLocked) {
        const srcPath = lockedTests.pathFor(id, current.pipelineRun.id, item.oldStageId)
        const dstPath = lockedTests.pathFor(id, runId, item.newStageId)
        await mkdir(dirname(dstPath), { recursive: true })
        await copyFile(srcPath, dstPath)
      }
    }

    let withdrawn: { askId: string | null; batchId: string | null }[] = []
    const oldLiveSessionIds: string[] = []
    let createdRun: PipelineRun | null = null

    const updated = await this.deps.workstreams.mutate(id, (draft) => {
      const oldRun = draft.pipelineRun ?? null
      if (oldRun) {
        withdrawn = withdrawDecisionsInDraft(
          draft,
          (decision) => decision.stage?.pipelineRunId === oldRun.id,
          'Withdrawn: pipeline switched',
          at
        )
        for (const oldState of Object.values(oldRun.stages)) {
          for (const binding of oldState.sessions) {
            if (binding.endedAt === null) {
              binding.endedAt = at
              oldLiveSessionIds.push(binding.sessionId)
            }
          }
        }
      }

      const nextRun = createPipelineRunRecord({
        runId,
        definition,
        startStageId: params.startStageId,
        oldRun,
        at,
        isSwitch: true
      })
      createdRun = nextRun
      draft.pipelineRun = nextRun
      draft.activity.push({
        at,
        kind: 'pipeline-switched',
        summary: `Switched pipeline to "${definition.name}" at ${startStage.name}`,
        subject: nextRun.id
      })
    })

    for (const sessionId of oldLiveSessionIds) {
      await this.deps.stopSession(sessionId).catch((error) => {
        console.warn('[pipelines] failed to stop old run session on switch', sessionId, error)
      })
      this.deps.onSessionStopped?.(id, sessionId)
    }

    if (withdrawn.length > 0) {
      await this.deps.retireWithdrawnAsks?.(updated, withdrawn)
    }

    const run = createdRun ?? updated.pipelineRun!
    const context = resolveStageInputsContext(run, startStage)
    const missingNote =
      context.missingInputs.length > 0
        ? ` (missing inputs: ${context.missingInputs.join(', ')})`
        : ''
    const summary = `Switched pipeline to "${definition.name}" starting at ${startStage.name}${missingNote}`
    this.emitSignal(id, 'pipeline-switched', run.id, summary, true)

    await this.openStage(id, params.startStageId)
    return this.deps.workstreams.get(id).workstream
  }

  showStage(
    id: string | undefined,
    params: Omit<WorkstreamStageShowParams, 'id'>,
    caller: PipelineCaller
  ): StageView {
    const workstreamId = this.resolveWorkstreamId(id, caller)
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const run = workstream.pipelineRun
    if (!run) {
      throw workstreamError('pipeline_not_active', 'Workstream has no pipeline.')
    }
    const targetStageId = params.stageId ?? run.currentStageId
    if (!targetStageId) {
      throw workstreamError('stage_not_found', 'No current stage is set.')
    }
    const found = findStageAndState(run, targetStageId)
    if (!found) {
      throw workstreamError('stage_not_found', `Stage "${targetStageId}" not found.`)
    }
    const context = resolveStageInputsContext(run, found.stage)
    return {
      pipelineId: run.pipelineId,
      pipelineName: run.definition.name,
      stage: found.stage,
      state: found.state,
      previousHandoff: context.previousHandoff,
      resolvedInputs: context.resolvedInputs
    }
  }

  async launchSession(
    id: string | undefined,
    params: Omit<WorkstreamStageLaunchParams, 'id'>,
    caller: PipelineCaller
  ): Promise<StageLaunchResult> {
    if (caller.agentSessionId === null) {
      throw workstreamError('caller_not_allowed', 'Only the verified orchestrator can launch stage sessions.')
    }
    const workstreamId = await this.resolveWorkstreamIdForCaller(id, caller)
    const { workstream } = this.deps.workstreams.get(workstreamId)
    this.assertOrchestrator(workstream, caller)
    const { run, stage, state } = this.requireActiveStage(workstream, params.stageId)

    const member = this.resolveLaunchMember(workstream, params.memberWorkspaceKey, params.memberHostId)
    if (member && this.deps.gateRunner.lease.isHeld(member.workspaceKey)) {
      throw workstreamError(
        'member_gate_running',
        `Cannot launch session while a gate check runs on ${member.workspaceKey}.`
      )
    }

    const role = params.role
    const memberKey = member?.workspaceKey ?? null
    const roundPlan = this.planRoundAndRelaunch({
      workstream,
      run,
      stage,
      state,
      role,
      memberKey,
      explicitRelaunch: params.relaunch === true
    })

    if (!roundPlan.isRelaunch && roundPlan.relaunchBudgetExhausted) {
      // Unreachable branch kept exhaustive; explicit check is below.
    }
    if (roundPlan.relaunchBudgetExhausted) {
      await this.fileRelaunchesExhausted(workstream, run, stage, state, memberKey)
      throw workstreamError(
        'relaunches_exhausted',
        `${stage.name} has exhausted its ${effectiveRelaunches(stage, state)} allowed relaunches.`
      )
    }

    if (roundPlan.roundCapExceeded) {
      throw workstreamError(
        'round_cap_reached',
        `${stage.name} has reached its round cap (${effectiveRoundCap(stage, state)}).`
      )
    }

    if (
      stage.rounds?.mode === 'check-then-fix' &&
      role === 'fix' &&
      !roundPlan.hasFailVerdictInRound
    ) {
      throw workstreamError(
        'round_check_required',
        'Cannot launch fix until a check fail verdict is recorded in the current round.'
      )
    }

    if (roundPlan.roundCapDecisionOpen && role === 'fix') {
      throw workstreamError(
        'round_check_required',
        'Cannot launch fix while a round-cap decision is open.'
      )
    }

    // State check after round-cap/round-check guards so SC-4 returns round errors even when waiting-on-you.
    if (state.status !== 'open' && state.status !== 'in-round') {
      throw workstreamError(
        'stage_not_open',
        `Stage "${stage.id}" is ${state.status}, not open for session launches.`
      )
    }

    const reviewMembers = member ? [member] : workstream.members
    const reviewMemberKeys = reviewMembers.map((m) => m.workspaceKey)

    // No-progress (unchanged tree fingerprint) check at the start of round > 1
    if (
      stage.rounds?.stopOnNoProgress &&
      roundPlan.targetRound !== null &&
      roundPlan.targetRound > 1 &&
      !roundPlan.isRelaunch &&
      ((stage.rounds.mode === 'check-then-fix' && role === 'check') ||
        (stage.rounds.mode === 'single-agent' && role === 'work'))
    ) {
      const prevRound = state.rounds.find((record) => record.round === roundPlan.targetRound! - 1)
      if (prevRound) {
        const currentFingerprints = await this.collectMemberFingerprints(workstream, reviewMembers)
        const checkedKeys = Object.keys(currentFingerprints)
        const unchanged =
          checkedKeys.length > 0 &&
          checkedKeys.every(
            (key) =>
              prevRound.treeFingerprintByMember[key] !== undefined &&
              prevRound.treeFingerprintByMember[key] === currentFingerprints[key]
          )
        if (unchanged) {
          this.emitSignal(
            workstreamId,
            'stage-rounds-ended',
            `${stage.id}:${roundPlan.targetRound - 1}`,
            `${stage.name} rounds ended (no-progress: tree unchanged since round ${roundPlan.targetRound - 1})`,
            false
          )
          if (stage.gate.kind === 'orchestrator') {
            await this.passAndAdvanceStage(workstreamId, stage.id, 'gate')
            throw workstreamError(
              'round_cap_reached',
              `${stage.name} ended due to no-progress and advanced.`
            )
          }
          await this.fileRoundCapDecision(
            workstream,
            run,
            stage,
            state,
            roundPlan.targetRound - 1,
            reviewMemberKeys,
            'no-progress'
          )
          throw workstreamError(
            'round_cap_reached',
            `${stage.name} stopped early due to no-progress.`
          )
        }
      }
    }

    const roundSide =
      stage.rounds?.mode === 'check-then-fix'
        ? role === 'check'
          ? stage.rounds.check
          : stage.rounds.fix
        : stage.rounds?.mode === 'single-agent'
          ? stage.rounds.agent
          : undefined
    const cast = roundSide?.cast ?? stage.cast
    const stageSkill = roundSide?.skill ?? stage.skill
    const stagePrompt = roundSide?.prompt ?? stage.prompt
    const override: CastOverride | null = state.castOverrides[role] ?? null
    const isRemoteMember = member !== null && !isLocalHostId(member.hostId, workstream.ownerHostId)
    const localMemberWorkspace =
      member && !isRemoteMember ? await this.deps.resolveLocalWorkspace(member.workspaceKey) : null
    const memberPath = localMemberWorkspace?.path ?? null

    const enabledAgents = await this.deps.enabledAgents()
    const skillAvailability = stageSkill
      ? await this.deps.skillAvailability({
          skill: stageSkill,
          homePath: workstream.home.folderPath,
          memberPath
        })
      : null

    const castResult = resolveCastFromCandidates({
      cast,
      defaultWorkerAgent:
        workstream.settings.defaultWorkerAgent !== null &&
        isTuiAgent(workstream.settings.defaultWorkerAgent)
          ? workstream.settings.defaultWorkerAgent
          : null,
      override,
      role,
      stageSkill,
      allowPromptOnly: state.allowPromptOnly,
      isRemoteMember,
      authorFamilies: authorFamilies(workstream, reviewMemberKeys),
      enabledAgents,
      tierOverrides: this.deps.tierOverrides?.(),
      skillAvailability
    })

    if (!castResult.ok) {
      if (castResult.kind === 'missing-skill') {
        const question = buildStageDecisionQuestion({
          kind: 'missing-skill',
          stage,
          state,
          skill: castResult.skill
        })
        const { decision } = await this.deps.decisions.fileForPipeline(workstreamId, {
          question,
          options: optionsForStageDecision('missing-skill'),
          stage: {
            kind: 'missing-skill',
            pipelineRunId: run.id,
            stageId: stage.id,
            round: roundPlan.targetRound,
            sessionId: null,
            skill: castResult.skill,
            degradedFrom: [],
            memberKeys: reviewMemberKeys
          }
        })
        this.emitSignal(
          workstreamId,
          'stage-session-launch-failed',
          `${stage.id}:${roundPlan.targetRound ?? 0}:${role}`,
          `Could not launch ${stage.name} (${role}): missing skill ${castResult.skill}`,
          false
        )
        return {
          ok: false,
          reason: 'missing-skill',
          workstream: this.deps.workstreams.get(workstreamId).workstream,
          decision
        }
      }

      const question = buildStageDecisionQuestion({
        kind: 'cast-fallback',
        stage,
        state,
        role
      })
      const { decision } = await this.deps.decisions.fileForPipeline(workstreamId, {
        question,
        options: optionsForStageDecision('cast-fallback', { flatOptions: castResult.options }),
        stage: {
          kind: 'cast-fallback',
          pipelineRunId: run.id,
          stageId: stage.id,
          round: roundPlan.targetRound,
          sessionId: null,
          skill: stageSkill,
          degradedFrom: [],
          memberKeys: reviewMemberKeys
        }
      })
      this.emitSignal(
        workstreamId,
        'stage-session-launch-failed',
        `${stage.id}:${roundPlan.targetRound ?? 0}:${role}`,
        `Could not launch ${stage.name} (${role}): no agent fits cast rule`,
        false
      )
      return {
        ok: false,
        reason: 'no-agent-fits',
        workstream: this.deps.workstreams.get(workstreamId).workstream,
        decision
      }
    }

    const inputsCtx = resolveStageInputsContext(run, stage)
    const brief = buildStageBrief({
      workstreamName: workstream.name,
      stage,
      role,
      round: roundPlan.targetRound,
      skillPointer: state.allowPromptOnly ? null : stageSkill,
      prompt: stagePrompt,
      resolvedInputs: inputsCtx.resolvedInputs,
      missingInputs: inputsCtx.missingInputs,
      previousHandoff: inputsCtx.previousHandoff,
      extraBrief: params.brief
    })

    // Check continueSession eligibility (only when not relaunching a dead session)
    let continuedCandidate: StageSessionBinding | null = null
    if (!roundPlan.isRelaunch && !isRemoteMember && castResult.surface === 'chat') {
      const candidate = findContinueSessionCandidate({
        run,
        stage,
        stageState: state,
        role,
        memberKey,
        ownerHostId: workstream.ownerHostId,
        agent: castResult.agent,
        model: castResult.model
      })
      if (candidate && (await this.deps.isSessionAlive(candidate.sessionId))) {
        const turnResult = await this.deps.sendTurn(candidate.sessionId, brief)
        if (turnResult.ok) {
          continuedCandidate = candidate
        }
      }
    }

    let launchedSessionId: string
    if (continuedCandidate) {
      launchedSessionId = continuedCandidate.sessionId
    } else {
      const launched = await this.deps.launchWorker({
        workstream,
        stage,
        role,
        member,
        memberPath,
        surface: castResult.surface,
        agent: castResult.agent,
        model: castResult.model,
        effort: castResult.effort,
        brief,
        readOnly: role === 'check',
        interactive: false,
        additionalDirectories: []
      })
      launchedSessionId = launched.sessionId
    }

    let newBinding!: StageSessionBinding
    let updated!: Workstream
    try {
      const fingerprints =
        roundPlan.targetRound !== null
          ? await this.collectMemberFingerprints(workstream, reviewMembers)
          : {}
      const memberHeads =
        roundPlan.targetRound !== null || role === 'check'
          ? await this.readHeadsForMembers(workstream, reviewMembers)
          : {}
      const at = new Date(this.now()).toISOString()
      newBinding = {
        sessionId: launchedSessionId,
        role,
        memberKey,
        hostId: member?.hostId ?? workstream.ownerHostId,
        surface: castResult.surface,
        agent: castResult.agent,
        model: castResult.model,
        family: castResult.family,
        castReason: castResult.reason,
        round: roundPlan.targetRound,
        relaunchOf: roundPlan.relaunchOfSessionId,
        taintedAsAuthor: false,
        startedAt: at,
        endedAt: null
      }

      let createdRoundRecord = false
      updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        if (!draftRun || draftRun.id !== run.id) {
          throw workstreamError('pipeline_not_active', 'Pipeline changed during launch.')
        }
        const draftStageState = draftRun.stages[stage.id]
        if (!draftStageState) {
          throw workstreamError('stage_not_found', `Stage "${stage.id}" not found.`)
        }
        if (
          draftRun.status !== 'running' ||
          draftRun.currentStageId !== stage.id ||
          (draftStageState.status !== 'open' && draftStageState.status !== 'in-round')
        ) {
          throw workstreamError(
            'stage_not_open',
            `Stage "${stage.id}" is no longer open for session launches.`
          )
        }

        // Close previous live binding if continuing the same sessionId
        if (continuedCandidate) {
          for (const s of Object.values(draftRun.stages)) {
            for (const b of s.sessions) {
              if (b.sessionId === continuedCandidate.sessionId && b.endedAt === null) {
                b.endedAt = at
              }
            }
          }
        }

        delete draftStageState.castOverrides[role]
        if (roundPlan.isRelaunch) {
          draftStageState.relaunches += 1
        }
        if (roundPlan.targetRound !== null) {
          draftStageState.round = roundPlan.targetRound
          draftStageState.status = 'in-round'
          let roundRecord: StageRoundRecord | undefined = draftStageState.rounds.find(
            (r) => r.round === roundPlan.targetRound
          )
          if (!roundRecord) {
            createdRoundRecord = true
            roundRecord = {
              round: roundPlan.targetRound,
              startedAt: at,
              treeFingerprintByMember: fingerprints,
              findingsSignature: null,
              sessionIds: []
            }
            draftStageState.rounds.push(roundRecord)
          }
          roundRecord.sessionIds.push(launchedSessionId)
        }
        draftStageState.sessions.push(newBinding)
        draftRun.updatedAt = at
      })
      if (roundPlan.targetRound !== null && createdRoundRecord) {
        const key = roundStartKey(run.id, stage.id, roundPlan.targetRound)
        const existing = this.roundStartHeadByRoundKey.get(key)
        this.roundStartHeadByRoundKey.set(key, { ...memberHeads, ...existing })
      }
      if (role === 'check') {
        this.checkStartHeadBySession.set(launchedSessionId, memberHeads)
      }
    } catch (error) {
      if (!continuedCandidate) {
        await this.deps.stopSession(launchedSessionId).catch(() => undefined)
      }
      throw error
    }

    this.emitSignal(
      workstreamId,
      'stage-session-launched',
      `${stage.id}:${roundPlan.targetRound ?? 0}:${launchedSessionId}`,
      `Launched ${role} session ${launchedSessionId} (${castResult.agent}, ${castResult.reason}) for ${stage.name}`,
      false
    )

    return { ok: true, workstream: updated, binding: newBinding }
  }

  async writeHandoff(
    id: string | undefined,
    params: Omit<WorkstreamStageHandoffParams, 'id'>,
    caller: PipelineCaller
  ): Promise<Workstream> {
    if (caller.agentSessionId === null) {
      throw workstreamError('caller_not_allowed', 'Only an orchestrator or bound stage session can write handoff.')
    }
    const workstreamId = await this.resolveWorkstreamIdForCaller(id, caller)
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const { run, stage, state } = this.requireActiveStage(workstream, params.stageId)

    const isOrchestrator = workstream.orchestrator.agentSessionId === caller.agentSessionId
    const callerBinding = state.sessions.find((s) => s.sessionId === caller.agentSessionId)
    if (!isOrchestrator && !callerBinding) {
      throw workstreamError(
        'caller_not_allowed',
        'Only the orchestrator or a session bound to the current stage can record handoff.'
      )
    }

    const at = new Date(this.now()).toISOString()
    return this.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      if (!draftRun || draftRun.id !== run.id) {
        throw workstreamError('pipeline_not_active', 'Pipeline is no longer active.')
      }
      const draftState = draftRun.stages[stage.id]
      if (!draftState) {
        throw workstreamError('stage_not_found', `Stage "${stage.id}" not found.`)
      }
      draftState.handoffNote = params.note
      if (params.outputs) {
        draftState.outputs = { ...draftState.outputs, ...params.outputs }
      }
      if (params.testCommand !== undefined || params.testFile !== undefined) {
        const memberKey =
          callerBinding?.memberKey ??
          workstream.members[0]?.workspaceKey ??
          workstream.home.workspaceKey
        draftState.declaredTest = {
          memberKey,
          command: params.testCommand ?? draftState.declaredTest?.command ?? '',
          testFilePath: params.testFile ?? draftState.declaredTest?.testFilePath ?? ''
        }
      }
      draftRun.updatedAt = at
    })
  }

  async recordVerdict(
    id: string | undefined,
    params: Omit<WorkstreamStageVerdictParams, 'id'>,
    caller: PipelineCaller
  ): Promise<Workstream> {
    if (params.verdict === 'fail' && params.findingKeys.length === 0) {
      throw new PublicRpcError(
        'invalid_argument',
        'invalid_argument',
        [],
        undefined,
        'A fail verdict must include at least one finding key.'
      )
    }

    if (caller.agentSessionId === null) {
      if (id) {
        await this.appendVerdictRefused(id, params.stageId, 'null caller')
      }
      throw workstreamError('caller_not_allowed', 'Unverified callers cannot record verdicts.')
    }

    const workstreamId = await this.resolveWorkstreamIdForCaller(id, caller)
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const { run, stage, state } = this.requireActiveStage(workstream, params.stageId)

    let targetBinding: StageSessionBinding | undefined
    let relayedBy: 'orchestrator' | null = null

    if (params.relayedFrom !== undefined) {
      if (workstream.orchestrator.agentSessionId !== caller.agentSessionId) {
        await this.appendVerdictRefused(workstreamId, stage.id, `caller ${caller.agentSessionId} is not orchestrator`)
        throw workstreamError('caller_not_allowed', 'Only the orchestrator can relay remote verdicts.')
      }
      targetBinding = state.sessions.findLast(
        (s) =>
          s.sessionId === params.relayedFrom &&
          s.role === 'check' &&
          !isLocalHostId(s.hostId, workstream.ownerHostId) &&
          s.endedAt === null &&
          (stage.rounds === null || s.round === state.round)
      )
      if (!targetBinding) {
        await this.appendVerdictRefused(
          workstreamId,
          stage.id,
          `relayedFrom ${params.relayedFrom} is not an active current-round remote check binding`
        )
        throw workstreamError(
          'caller_not_allowed',
          'relayedFrom must name an active current-round remote check session bound to this stage.'
        )
      }
      relayedBy = 'orchestrator'
    } else {
      targetBinding = state.sessions.findLast(
        (s) =>
          s.sessionId === caller.agentSessionId &&
          s.role === 'check' &&
          isLocalHostId(s.hostId, workstream.ownerHostId) &&
          s.endedAt === null &&
          (stage.rounds === null || s.round === state.round)
      )
      if (!targetBinding) {
        await this.appendVerdictRefused(
          workstreamId,
          stage.id,
          `session ${caller.agentSessionId} is not an active current-round local check binding`
        )
        throw workstreamError(
          'caller_not_allowed',
          'Only an active current-round local check session bound to this stage can record a verdict.'
        )
      }
      if (isAuthor(workstream, caller.agentSessionId) || targetBinding.taintedAsAuthor) {
        await this.appendVerdictRefused(
          workstreamId,
          stage.id,
          `Verdict from ${caller.agentSessionId} refused: session is an author`
        )
        throw workstreamError(
          'verdict_from_author',
          `Session ${caller.agentSessionId} is an author and cannot record a reviewer verdict.`
        )
      }
    }

    const round = targetBinding.round ?? Math.max(1, state.round)
    const memberKey = targetBinding.memberKey ?? '_home_'
    const reviewedMembers = targetBinding.memberKey
      ? workstream.members.filter((m) => m.workspaceKey === targetBinding.memberKey)
      : workstream.members

    if (relayedBy === null) {
      const roundRecord =
        stage.rounds !== null ? state.rounds.find((record) => record.round === round) : undefined
      for (const member of reviewedMembers) {
        if (!isLocalHostId(member.hostId, workstream.ownerHostId)) {
          continue
        }
        const resolved = await this.deps.resolveLocalWorkspace(member.workspaceKey)
        if (resolved?.kind !== 'git') {
          continue
        }
        if ((await this.readGitDirty(resolved.path)) === true) {
          await this.refuseTaintedCheckVerdict({
            workstreamId,
            stageId: stage.id,
            sessionId: targetBinding.sessionId,
            isRoundStage: stage.rounds !== null,
            activitySummary: `Verdict from ${caller.agentSessionId} refused: dirty working tree on ${member.workspaceKey}`,
            errorMessage: `Session ${caller.agentSessionId} has uncommitted changes in ${member.workspaceKey} and cannot record a reviewer verdict.`
          })
        }
        const checkLaunchHead = this.checkStartHeadBySession.get(targetBinding.sessionId)?.[
          member.workspaceKey
        ]
        const hasFixInRound =
          stage.rounds !== null &&
          state.sessions.some(
            (s) =>
              (s.role === 'fix' || s.role === 'work') &&
              s.round === round &&
              (s.memberKey === null || s.memberKey === member.workspaceKey)
          )
        const hasPriorFixOrWork = state.sessions.some(
          (s) =>
            (s.role === 'fix' || s.role === 'work') &&
            (stage.rounds === null || (s.round !== null && s.round < round)) &&
            (s.memberKey === null || s.memberKey === member.workspaceKey)
        )
        const fallbackBaseline = !hasFixInRound
          ? (extractHeadFromFingerprint(roundRecord?.treeFingerprintByMember[member.workspaceKey]) ??
            this.roundStartHeadByRoundKey.get(roundStartKey(run.id, stage.id, round))?.[
              member.workspaceKey
            ] ??
            (!hasPriorFixOrWork ? state.startingCommitByMember[member.workspaceKey] : undefined))
          : undefined
        const baselineHead = checkLaunchHead ?? fallbackBaseline
        if (baselineHead) {
          const currentHead = await this.readGitHead(resolved.path)
          if (currentHead && currentHead !== baselineHead) {
            await this.refuseTaintedCheckVerdict({
              workstreamId,
              stageId: stage.id,
              sessionId: targetBinding.sessionId,
              isRoundStage: stage.rounds !== null,
              activitySummary: `Verdict from ${caller.agentSessionId} refused: HEAD moved on ${member.workspaceKey} (${baselineHead.slice(0, 8)} -> ${currentHead.slice(0, 8)})`,
              errorMessage: `Session ${caller.agentSessionId} moved HEAD in ${member.workspaceKey} and cannot record a reviewer verdict.`
            })
          }
        }
      }
    }

    const headByMember = await this.readHeadsForMembers(workstream, reviewedMembers)
    const sig = params.verdict === 'fail' ? findingsSignature(params.findingKeys) : null

    const prevRound =
      params.verdict === 'fail' && stage.rounds?.stopOnNoProgress && round > 1
        ? state.rounds.find((record) => record.round === round - 1)
        : undefined
    const sameFindings =
      prevRound?.findingsSignature !== undefined &&
      prevRound.findingsSignature !== null &&
      prevRound.findingsSignature === sig

    const cap = effectiveRoundCap(stage, state)
    const atCap = params.verdict === 'fail' && round >= cap
    const at = new Date(this.now()).toISOString()

    const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      if (!draftRun || draftRun.id !== run.id) {
        throw workstreamError('pipeline_not_active', 'Pipeline is no longer active.')
      }
      const draftState = draftRun.stages[stage.id]
      if (!draftState) {
        throw workstreamError('stage_not_found', `Stage "${stage.id}" not found.`)
      }
      const draftBinding = draftState.sessions.findLast(
        (s) =>
          s.sessionId === targetBinding.sessionId &&
          s.role === 'check' &&
          s.endedAt === null &&
          (stage.rounds === null || s.round === draftState.round)
      )
      if (!draftBinding) {
        throw workstreamError(
          'caller_not_allowed',
          'Check session binding is no longer active for the current round.'
        )
      }
      if (relayedBy === null && (isAuthor(draft, targetBinding.sessionId) || draftBinding.taintedAsAuthor)) {
        throw workstreamError(
          'verdict_from_author',
          `Session ${targetBinding.sessionId} is an author and cannot record a reviewer verdict.`
        )
      }
      draftState.verdicts.push({
        bySessionId: targetBinding.sessionId,
        relayedBy,
        memberKey,
        round,
        status: params.verdict,
        summary: params.summary,
        findingKeys: [...params.findingKeys],
        headByMember,
        at
      })
      const roundRecord = draftState.rounds.find((record) => record.round === round)
      if (roundRecord && sig !== null) {
        roundRecord.findingsSignature = sig
      }
      draftRun.updatedAt = at
    })

    const memberKeys = reviewedMembers.map((m) => m.workspaceKey)
    if (sameFindings) {
      this.emitSignal(
        workstreamId,
        'stage-rounds-ended',
        `${stage.id}:${round}`,
        `${stage.name} rounds ended (no-progress: repeated same findings in round ${round})`,
        false
      )
      if (stage.gate.kind === 'orchestrator') {
        return this.passAndAdvanceStage(workstreamId, stage.id, 'gate')
      }
      await this.fileRoundCapDecision(
        updated,
        updated.pipelineRun!,
        stage,
        updated.pipelineRun!.stages[stage.id]!,
        round,
        memberKeys,
        'no-progress'
      )
      return this.deps.workstreams.get(workstreamId).workstream
    }

    if (atCap) {
      this.emitSignal(
        workstreamId,
        'stage-round-finished',
        `${stage.id}:${round}`,
        `${stage.name} round ${round} of ${cap} finished with ${params.findingKeys.length} finding(s)`,
        false
      )
      this.emitSignal(
        workstreamId,
        'stage-rounds-ended',
        `${stage.id}:${round}`,
        `${stage.name} reached round cap (${round} of ${cap})`,
        false
      )
      await this.fileRoundCapDecision(
        updated,
        updated.pipelineRun!,
        stage,
        updated.pipelineRun!.stages[stage.id]!,
        round,
        memberKeys,
        'cap'
      )
      return this.deps.workstreams.get(workstreamId).workstream
    }

    this.emitSignal(
      workstreamId,
      'stage-round-finished',
      `${stage.id}:${round}`,
      params.verdict === 'pass'
        ? `${stage.name} round ${round} passed: ${params.summary}`
        : `${stage.name} round ${round} finished (${params.findingKeys.length} findings); fix may start`,
      false
    )
    return updated
  }

  async requestAdvance(
    id: string | undefined,
    params: Omit<WorkstreamStageAdvanceParams, 'id'>,
    caller: PipelineCaller
  ): Promise<StageAdvanceResult> {
    const workstreamId = await this.resolveWorkstreamIdForCaller(id, caller)
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const { run, stage, state } = this.requireActiveStage(workstream, params.stageId)

    const isOrchestrator =
      caller.agentSessionId !== null &&
      workstream.orchestrator.agentSessionId === caller.agentSessionId
    const isBoundToStage =
      caller.agentSessionId !== null &&
      state.sessions.some((session) => session.sessionId === caller.agentSessionId)
    const allowed = stage.interactive
      ? isOrchestrator || caller.userTransport === true || isBoundToStage
      : isOrchestrator
    if (!allowed) {
      throw workstreamError('caller_not_allowed', 'Caller is not permitted to advance this stage.')
    }

    const flightKey = `${workstreamId}:${stage.id}`
    if (this.inFlightAdvances.has(flightKey) || state.status === 'checking-gate') {
      throw workstreamError('stage_gate_in_progress', `Gate check for ${stage.name} is already running.`)
    }

    this.inFlightAdvances.add(flightKey)
    try {
      // Step 1: Declared outputs must exist
      const missingOutputs = await this.findMissingOutputs(workstream, stage, state)
      if (missingOutputs.length > 0) {
        return {
          outcome: 'missing-outputs',
          workstream,
          missingOutputs
        }
      }

      // Step 2: Gate evaluation
      if (stage.gate.kind === 'orchestrator') {
        return await this.finishStageGatePassed(workstreamId, stage)
      }

      if (stage.gate.kind === 'approval') {
        const question = buildStageDecisionQuestion({
          kind: 'stage-approval',
          stage,
          state,
          mergedHandoff: stage.handoffApproval
        })
        const decision = await this.fileApprovalAndWait(workstreamId, run.id, stage, state, {
          kind: 'stage-approval',
          question,
          degradedFrom: [],
          memberKeys: workstream.members.map((m) => m.workspaceKey)
        })
        return {
          outcome: 'needs-decision',
          workstream: this.deps.workstreams.get(workstreamId).workstream,
          decision
        }
      }

      if (stage.gate.kind === 'reviewer') {
        const reviewCheck = await this.evaluateReviewerGate(workstream, stage, state)
        if (!reviewCheck.passed) {
          this.emitSignal(
            workstreamId,
            'stage-gate-failed',
            `${stage.id}:${state.round}`,
            `${stage.name} reviewer gate unmet: ${reviewCheck.reason}`,
            false
          )
          return {
            outcome: 'gate-failed',
            workstream,
            gateResults: reviewCheck.failedResults
          }
        }

        if (reviewCheck.relayedSummaries.length > 0) {
          const question = buildStageDecisionQuestion({
            kind: 'stage-approval',
            stage,
            state,
            degradedFrom: ['remote-check'],
            relayedSummaries: reviewCheck.relayedSummaries,
            mergedHandoff: stage.handoffApproval
          })
          const decision = await this.fileApprovalAndWait(workstreamId, run.id, stage, state, {
            kind: 'stage-approval',
            question,
            degradedFrom: ['remote-check'],
            memberKeys: reviewCheck.relayedMemberKeys
          })
          return {
            outcome: 'needs-decision',
            workstream: this.deps.workstreams.get(workstreamId).workstream,
            decision
          }
        }

        return await this.finishStageGatePassed(workstreamId, stage)
      }

      // stage.gate.kind === 'evidence'
      return await this.evaluateEvidenceGate(workstreamId, workstream, run, stage, state)
    } finally {
      this.inFlightAdvances.delete(flightKey)
    }
  }

  async requestSkip(
    id: string | undefined,
    params: Omit<WorkstreamStageSkipRequestParams, 'id'>,
    caller: PipelineCaller
  ): Promise<WorkstreamStageSkipRequestResult> {
    const workstreamId = await this.resolveWorkstreamIdForCaller(id, caller)
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const { run, stage, state } = this.requireActiveStage(workstream, params.stageId)

    const isOrchestrator =
      caller.agentSessionId !== null &&
      workstream.orchestrator.agentSessionId === caller.agentSessionId
    const isUser = caller.userTransport === true && !isOrchestrator
    if (!isUser && !isOrchestrator) {
      throw workstreamError('caller_not_allowed', 'Only the user or orchestrator can skip a stage.')
    }

    if (isUser) {
      const at = new Date(this.now()).toISOString()
      const liveSessionIds: string[] = []
      let withdrawn: { askId: string | null; batchId: string | null }[] = []

      const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stage.id]
        if (!draftRun || draftRun.id !== run.id || !draftState) {
          return
        }
        draftState.status = 'skipped'
        draftState.skippedBy = 'user'
        draftState.skipReason = params.reason
        draftState.finishedAt = at
        for (const binding of draftState.sessions) {
          if (binding.endedAt === null) {
            binding.endedAt = at
            liveSessionIds.push(binding.sessionId)
          }
        }
        withdrawn = withdrawDecisionsInDraft(
          draft,
          (d) => d.stage?.pipelineRunId === run.id && d.stage.stageId === stage.id,
          'Withdrawn: stage skipped by user',
          at
        )
        draft.activity.push({
          at,
          kind: 'stage-skipped',
          summary: `${stage.name} skipped by user: ${params.reason}`,
          subject: stage.id
        })
        draftRun.updatedAt = at
      })

      for (const sessionId of liveSessionIds) {
        await this.deps.stopSession(sessionId).catch(() => undefined)
        this.deps.onSessionStopped?.(workstreamId, sessionId)
      }
      if (withdrawn.length > 0) {
        await this.deps.retireWithdrawnAsks?.(updated, withdrawn)
      }
      this.emitSignal(
        workstreamId,
        'stage-skipped',
        `${stage.id}:${state.round}`,
        `${stage.name} skipped by user: ${params.reason}`,
        true
      )
      await this.advanceAfterStage(workstreamId, stage.id)
      return { workstream: this.deps.workstreams.get(workstreamId).workstream }
    }

    const question = buildStageDecisionQuestion({
      kind: 'stage-skip',
      stage,
      state,
      reason: params.reason
    })
    const { decision } = await this.deps.decisions.fileForPipeline(workstreamId, {
      question,
      options: optionsForStageDecision('stage-skip'),
      stage: {
        kind: 'stage-skip',
        pipelineRunId: run.id,
        stageId: stage.id,
        round: stage.rounds ? state.round : null,
        sessionId: null,
        skill: null,
        degradedFrom: [],
        memberKeys: []
      }
    })
    return {
      workstream: this.deps.workstreams.get(workstreamId).workstream,
      decision
    }
  }

  applySettlementInDraft(
    draft: Workstream,
    decision: Decision,
    choice: UserAnswer,
    at: string
  ): PipelineEffect[] {
    const meta = decision.stage
    const run = draft.pipelineRun
    if (!meta || !run || run.id !== meta.pipelineRunId) {
      return []
    }
    const stage = run.definition.stages.find((candidate) => candidate.id === meta.stageId)
    const stageState = run.stages[meta.stageId]
    if (!stage || !stageState) {
      return []
    }

    const settledBy = decision.settlement?.by ?? 'user'
    const transition = applyStageDecisionOutcome(draft, decision, choice, settledBy, at)
    if (!transition.applied) {
      return []
    }
    return this.buildTransitionEffects(draft, decision, stage, stageState, transition, choice, at)
  }

  applyReopenInDraft(
    draft: Workstream,
    decision: Decision,
    previous: DecisionSettlement,
    corrected: UserAnswer,
    at: string
  ): PipelineEffect[] {
    const meta = decision.stage
    const run = draft.pipelineRun
    if (!meta || !run || run.id !== meta.pipelineRunId) {
      return []
    }
    if (previous.optionId === corrected.optionId && previous.text === corrected.text) {
      return []
    }
    const found = findStageAndState(run, meta.stageId)
    if (!found) {
      return []
    }
    const { stage, state, index } = found

    if (run.status === 'completed' || run.status === 'stopped') {
      run.status = 'running'
    }

    const rolledBackStageIds = new Set<string>()
    const stopSessionIds: string[] = []
    for (let i = index + 1; i < run.definition.stages.length; i += 1) {
      const laterStage = run.definition.stages[i]!
      const laterState = run.stages[laterStage.id]
      if (laterState) {
        for (const binding of laterState.sessions) {
          if (binding.endedAt === null) {
            stopSessionIds.push(binding.sessionId)
          }
        }
      }
      run.stages[laterStage.id] = createEmptyStageState(laterStage.id)
      rolledBackStageIds.add(laterStage.id)
    }

    const withdrawn =
      rolledBackStageIds.size > 0
        ? withdrawDecisionsInDraft(
            draft,
            (candidate) =>
              candidate.id !== decision.id &&
              candidate.stage?.pipelineRunId === run.id &&
              rolledBackStageIds.has(candidate.stage.stageId),
            'Withdrawn: earlier stage decision reopened',
            at
          )
        : []

    this.undoPreviousOptionEffects(stage, state, decision.id, previous.optionId)
    run.currentStageId = stage.id
    state.status = stage.rounds ? 'in-round' : 'open'
    state.passedBy = null
    state.skippedBy = null
    state.skipReason = null
    state.finishedAt = null

    const transition = applyStageDecisionOutcome(draft, decision, corrected, 'user', at)
    const effects = this.buildTransitionEffects(
      draft,
      decision,
      stage,
      state,
      transition,
      corrected,
      at,
      stopSessionIds,
      withdrawn
    )

    effects.push({
      kind: 'signal',
      signalKind: 'stage-decision-reopened',
      subject: decision.id,
      summary: `Reopened decision for ${stage.name}: ${corrected.label}`,
      toLiaison: false
    })
    return effects
  }

  async runEffects(workstreamId: string, effects: PipelineEffect[]): Promise<void> {
    for (const effect of effects) {
      switch (effect.kind) {
        case 'stop-sessions': {
          for (const sessionId of effect.sessionIds) {
            await this.deps.stopSession(sessionId).catch((error) => {
              console.warn('[pipelines] failed to stop session', sessionId, error)
            })
            this.deps.onSessionStopped?.(workstreamId, sessionId)
          }
          break
        }
        case 'retire-withdrawn': {
          await this.deps.retireWithdrawnAsks?.(effect.workstream, effect.withdrawn)
          break
        }
        case 'reset-timers': {
          this.deps.onTimersReset?.(workstreamId, effect.sessionId)
          break
        }
        case 'relaunch-notice': {
          this.emitSignal(
            workstreamId,
            'stage-session-idle',
            `${effect.stageId}:0:${effect.sessionId}`,
            `Stuck session ${effect.sessionId} stopped for relaunch`,
            false
          )
          break
        }
        case 'forward-worker-answer': {
          await this.deps.forwardWorkerAnswer?.(effect.sessionId, effect.answer)
          break
        }
        case 'signal': {
          this.emitSignal(
            workstreamId,
            effect.signalKind,
            effect.subject,
            effect.summary,
            effect.toLiaison
          )
          break
        }
        case 'advance-after-stage': {
          await this.advanceAfterStage(workstreamId, effect.stageId)
          break
        }
      }
    }
  }

  stageHooks(): WorkstreamStageHooks<PipelineEffect> {
    return {
      onSettled: (draft, decision, choice, at) =>
        this.applySettlementInDraft(draft, decision, choice, at),
      onReopened: (draft, decision, previous, corrected, at) =>
        this.applyReopenInDraft(draft, decision, previous, corrected, at),
      runEffects: (workstreamId, effects) => this.runEffects(workstreamId, effects)
    }
  }

  // ── Internal helpers ────────────────────────────────────────────────────────────────────────────

  private async openStage(workstreamId: string, stageId: string): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const run = workstream.pipelineRun
    if (!run || run.status !== 'running') {
      return
    }
    const found = findStageAndState(run, stageId)
    if (!found) {
      return
    }
    const { stage, state } = found
    if (state.status !== 'waiting') {
      return
    }

    // 1. Evaluate skip conditions (unless required)
    const skipResult = await evaluateStageSkipConditions(workstream, stage, {
      resolveLocalWorkspace: this.deps.resolveLocalWorkspace,
      readGitDiffNumstat: this.readGitDiffNumstat,
      readGitChangedFiles: this.readGitChangedFiles,
      runShellSkipCondition: this.runShellSkipCondition,
      readPeerMemberState: this.deps.readPeerMemberState
    })
    if (skipResult?.met) {
      const at = new Date(this.now()).toISOString()
      await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stage.id]
        if (!draftRun || draftRun.id !== run.id || !draftState || draftState.status !== 'waiting') {
          return
        }
        draftRun.currentStageId = stage.id
        draftState.status = 'skipped'
        draftState.skippedBy = 'condition'
        draftState.skipReason = skipResult.reason
        draftState.finishedAt = at
        draft.activity.push({
          at,
          kind: 'stage-skipped',
          summary: `${stage.name} skipped: ${skipResult.reason}`,
          subject: stage.id
        })
        draftRun.updatedAt = at
      })
      this.emitSignal(
        workstreamId,
        'stage-skipped',
        `${stage.id}:${state.round}`,
        `${stage.name} skipped (${skipResult.reason})`,
        true
      )
      await this.advanceAfterStage(workstreamId, stage.id)
      return
    }

    const startingCommits = await this.readHeadsForMembers(workstream, workstream.members)
    const inheritedLockedTest =
      stage.gate.kind === 'evidence' &&
      stage.gate.check === 'fails-at-base-passes-now' &&
      !state.lockedTest
        ? findPriorLockedTest(run, stage.id)
        : null

    // 2. Interactive stage: Quirky launches native chat in home folder
    if (stage.interactive) {
      const additionalDirectories: string[] = []
      if (workstream.members.length > 0) {
        for (const member of workstream.members) {
          if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
            const resolved = await this.deps.resolveLocalWorkspace(member.workspaceKey)
            if (resolved) {
              additionalDirectories.push(resolved.path)
            }
          }
        }
      } else if (workstream.anchorRepoId && this.deps.resolveAnchorRepoPath) {
        const anchorPath = await this.deps.resolveAnchorRepoPath(workstream.anchorRepoId)
        if (anchorPath) {
          additionalDirectories.push(anchorPath)
        }
      }

      const enabledAgents = await this.deps.enabledAgents()
      const skillAvailability = stage.skill
        ? await this.deps.skillAvailability({
            skill: stage.skill,
            homePath: workstream.home.folderPath,
            memberPath: null
          })
        : null

      const castResult = resolveCastFromCandidates({
        cast: stage.cast,
        defaultWorkerAgent:
          workstream.settings.defaultWorkerAgent !== null &&
          isTuiAgent(workstream.settings.defaultWorkerAgent)
            ? workstream.settings.defaultWorkerAgent
            : null,
        override: state.castOverrides.work ?? null,
        role: 'work',
        stageSkill: stage.skill,
        allowPromptOnly: state.allowPromptOnly,
        isRemoteMember: false,
        authorFamilies: [],
        enabledAgents,
        tierOverrides: this.deps.tierOverrides?.(),
        skillAvailability
      })

      if (!castResult.ok) {
        const at = new Date(this.now()).toISOString()
        await this.deps.workstreams.mutate(workstreamId, (draft) => {
          const draftRun = draft.pipelineRun
          const draftState = draftRun?.stages[stage.id]
          if (!draftRun || draftRun.id !== run.id || !draftState) {
            return
          }
          draftRun.currentStageId = stage.id
          draftState.status = 'waiting-on-you'
          draftState.openedAt = at
          draftState.startingCommitByMember = startingCommits
          draft.activity.push({
            at,
            kind: 'stage-opened',
            summary: `Opened interactive stage ${stage.name}`,
            subject: stage.id
          })
          draftRun.updatedAt = at
        })
        this.emitSignal(
          workstreamId,
          'stage-opened',
          `${stage.id}:0`,
          `Opened ${stage.name} (waiting on user in interactive session)`,
          false
        )
        const decisionKind: StageDecisionKind =
          castResult.kind === 'missing-skill' ? 'missing-skill' : 'cast-fallback'
        await this.deps.decisions.fileForPipeline(workstreamId, {
          question: buildStageDecisionQuestion({
            kind: decisionKind,
            stage,
            state,
            skill: castResult.kind === 'missing-skill' ? castResult.skill : null,
            role: 'work'
          }),
          options: optionsForStageDecision(decisionKind, {
            flatOptions: castResult.kind === 'no-agent-fits' ? castResult.options : undefined
          }),
          stage: {
            kind: decisionKind,
            pipelineRunId: run.id,
            stageId: stage.id,
            round: null,
            sessionId: null,
            skill: castResult.kind === 'missing-skill' ? castResult.skill : stage.skill,
            degradedFrom: [],
            memberKeys: []
          }
        })
        this.emitSignal(
          workstreamId,
          'stage-session-launch-failed',
          `${stage.id}:0:work`,
          `Could not launch interactive stage ${stage.name}: ${castResult.kind}`,
          false
        )
        return
      }

      const inputsCtx = resolveStageInputsContext(run, stage)
      const brief = buildStageBrief({
        workstreamName: workstream.name,
        stage,
        role: 'work',
        round: null,
        skillPointer: state.allowPromptOnly ? null : stage.skill,
        prompt: stage.prompt,
        resolvedInputs: inputsCtx.resolvedInputs,
        missingInputs: inputsCtx.missingInputs,
        previousHandoff: inputsCtx.previousHandoff,
        readOnlyPaths: additionalDirectories
      })

      const { sessionId } = await this.deps.launchWorker({
        workstream,
        stage,
        role: 'work',
        member: null,
        memberPath: workstream.home.folderPath,
        surface: 'chat',
        agent: castResult.agent,
        model: castResult.model,
        effort: castResult.effort,
        brief,
        readOnly: false,
        interactive: true,
        additionalDirectories
      })

      const at = new Date(this.now()).toISOString()
      const binding: StageSessionBinding = {
        sessionId,
        role: 'work',
        memberKey: null,
        hostId: workstream.ownerHostId,
        surface: 'chat',
        agent: castResult.agent,
        model: castResult.model,
        family: castResult.family,
        castReason: castResult.reason,
        round: null,
        relaunchOf: null,
        taintedAsAuthor: false,
        startedAt: at,
        endedAt: null
      }

      let committed = false
      try {
        await this.deps.workstreams.mutate(workstreamId, (draft) => {
          const draftRun = draft.pipelineRun
          const draftState = draftRun?.stages[stage.id]
          if (!draftRun || draftRun.id !== run.id || !draftState || draftState.status !== 'waiting') {
            return
          }
          committed = true
          draftRun.currentStageId = stage.id
          draftState.status = 'waiting-on-you'
          draftState.openedAt = at
          draftState.startingCommitByMember = startingCommits
          if (inheritedLockedTest) {
            draftState.lockedTest = inheritedLockedTest
          }
          draftState.sessions.push(binding)
          draft.activity.push({
            at,
            kind: 'stage-opened',
            summary: `Opened interactive stage ${stage.name}`,
            subject: stage.id
          })
          draftRun.updatedAt = at
        })
      } catch (error) {
        await this.deps.stopSession(sessionId).catch(() => undefined)
        throw error
      }
      if (!committed) {
        await this.deps.stopSession(sessionId).catch(() => undefined)
        return
      }
      this.emitSignal(
        workstreamId,
        'stage-opened',
        `${stage.id}:0`,
        `Opened interactive stage ${stage.name} (session ${sessionId})`,
        false
      )
      return
    }

    // 3. Non-interactive stage
    const at = new Date(this.now()).toISOString()
    const initialRound = stage.rounds ? 1 : 0
    await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (!draftRun || draftRun.id !== run.id || !draftState || draftState.status !== 'waiting') {
        return
      }
      draftRun.currentStageId = stage.id
      draftState.status = stage.rounds ? 'in-round' : 'open'
      draftState.round = initialRound
      draftState.openedAt = at
      draftState.startingCommitByMember = startingCommits
      if (inheritedLockedTest) {
        draftState.lockedTest = inheritedLockedTest
      }
      draft.activity.push({
        at,
        kind: 'stage-opened',
        summary: `Opened stage ${stage.name}`,
        subject: stage.id
      })
      draftRun.updatedAt = at
    })

    const inputsCtx = resolveStageInputsContext(run, stage)
    const missingNote =
      inputsCtx.missingInputs.length > 0
        ? ` (missing inputs: ${inputsCtx.missingInputs.join(', ')})`
        : ''
    const handoffHint =
      inputsCtx.previousHandoff !== null ? ' — previous handoff available' : ''
    this.emitSignal(
      workstreamId,
      'stage-opened',
      `${stage.id}:${initialRound}`,
      `Opened stage ${stage.name}${missingNote}${handoffHint}`,
      false
    )
  }

  private async advanceAfterStage(workstreamId: string, stageId: string): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const run = workstream.pipelineRun
    if (!run || run.status !== 'running') {
      return
    }
    const index = run.definition.stages.findIndex((s) => s.id === stageId)
    if (index === -1) {
      return
    }
    const nextStage = run.definition.stages[index + 1]
    if (nextStage) {
      await this.openStage(workstreamId, nextStage.id)
      return
    }

    const at = new Date(this.now()).toISOString()
    await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      if (!draftRun || draftRun.id !== run.id || draftRun.status !== 'running') {
        return
      }
      draftRun.status = 'completed'
      draftRun.currentStageId = null
      draftRun.updatedAt = at
      draft.activity.push({
        at,
        kind: 'pipeline-completed',
        summary: `Pipeline "${draftRun.definition.name}" completed`,
        subject: draftRun.id
      })
    })

    this.emitSignal(
      workstreamId,
      'pipeline-complete',
      run.id,
      `Pipeline "${run.definition.name}" completed after ${run.definition.stages[index]!.name}`,
      true
    )
  }

  private async passAndAdvanceStage(
    workstreamId: string,
    stageId: string,
    passedBy: 'gate' | 'approved' | 'accepted'
  ): Promise<Workstream> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const run = workstream.pipelineRun
    if (!run) {
      throw workstreamError('pipeline_not_active', 'Workstream has no active pipeline.')
    }
    const found = findStageAndState(run, stageId)
    if (!found) {
      throw workstreamError('stage_not_found', `Stage "${stageId}" not found.`)
    }
    const at = new Date(this.now()).toISOString()
    const liveSessionIds: string[] = []
    const laterStages = run.definition.stages.slice(found.index + 1)
    const laterStageMayContinue = laterStages.some(
      (later) => later.continueSession || later.rounds?.fix?.continueSession
    )
    const lastContinuableBindingId = laterStageMayContinue
      ? found.state.sessions
          .toReversed()
          .find(
            (b) =>
              b.endedAt === null &&
              (b.role === 'work' || b.role === 'fix') &&
              b.surface === 'chat' &&
              isLocalHostId(b.hostId, workstream.ownerHostId)
          )?.sessionId ?? null
      : null

    const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stageId]
      if (!draftRun || draftRun.id !== run.id || !draftState) {
        return
      }
      draftState.status = 'passed'
      draftState.passedBy = passedBy
      draftState.finishedAt = at
      for (const binding of draftState.sessions) {
        if (binding.endedAt === null && binding.sessionId !== lastContinuableBindingId) {
          binding.endedAt = at
          liveSessionIds.push(binding.sessionId)
        }
      }
      draft.activity.push({
        at,
        kind: 'stage-passed',
        summary: `${found.stage.name} passed (${passedBy})`,
        subject: stageId
      })
      draftRun.updatedAt = at
    })

    for (const sessionId of liveSessionIds) {
      await this.deps.stopSession(sessionId).catch(() => undefined)
      this.deps.onSessionStopped?.(workstreamId, sessionId)
    }

    this.emitSignal(
      workstreamId,
      'stage-passed',
      `${stageId}:${found.state.round}`,
      `${found.stage.name} passed (${passedBy})`,
      true
    )
    await this.advanceAfterStage(workstreamId, stageId)
    return this.deps.workstreams.get(workstreamId).workstream ?? updated
  }

  private async finishStageGatePassed(
    workstreamId: string,
    stage: PipelineStage,
    gateResults?: MemberGateCheckResult[]
  ): Promise<StageAdvanceResult> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const run = workstream.pipelineRun!
    const state = run.stages[stage.id]!

    if (stage.handoffApproval) {
      const question = buildStageDecisionQuestion({
        kind: 'handoff-approval',
        stage,
        state
      })
      const decision = await this.fileApprovalAndWait(workstreamId, run.id, stage, state, {
        kind: 'handoff-approval',
        question,
        degradedFrom: [],
        memberKeys: workstream.members.map((m) => m.workspaceKey)
      })
      return {
        outcome: 'needs-decision',
        workstream: this.deps.workstreams.get(workstreamId).workstream,
        decision,
        ...(gateResults ? { gateResults } : {})
      }
    }

    const updated = await this.passAndAdvanceStage(workstreamId, stage.id, 'gate')
    return {
      outcome: 'passed',
      workstream: updated,
      ...(gateResults ? { gateResults } : {})
    }
  }

  private async evaluateEvidenceGate(
    workstreamId: string,
    workstream: Workstream,
    run: PipelineRun,
    stage: PipelineStage,
    state: StageRunState
  ): Promise<StageAdvanceResult> {
    const priorStatus: StageStatus = state.status
    const membersToCheck = await this.selectEvidenceGateMembers(workstream, run, stage, state)

    let gateResults: MemberGateCheckResult[]
    try {
      gateResults = await this.deps.gateRunner.runGate({
        workstream,
        stage,
        stageRun: state,
        members: membersToCheck,
        pipelineRunId: run.id,
        persistGateIntent: async (intent: GateRunIntent | null) => {
          await this.deps.workstreams.mutate(workstreamId, (draft) => {
            const draftRun = draft.pipelineRun
            const draftState = draftRun?.stages[stage.id]
            if (!draftRun || draftRun.id !== run.id || !draftState) {
              return
            }
            if (intent) {
              draftState.status = 'checking-gate'
              draftState.gateRun = intent
            } else {
              if (draftState.status === 'checking-gate') {
                draftState.status = priorStatus
              }
              draftState.gateRun = null
            }
            draftRun.updatedAt = new Date(this.now()).toISOString()
          })
        }
      })
    } catch (error) {
      await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stage.id]
        if (draftRun && draftRun.id === run.id && draftState) {
          if (draftState.status === 'checking-gate') {
            draftState.status = priorStatus
          }
          draftState.gateRun = null
        }
      })
      throw error
    }

    const hasCheckError = gateResults.some((r) => r.status === 'check-error')
    const hasFailed = gateResults.some((r) => r.status === 'failed')
    const hasCommitFirstOrBusy = gateResults.some(
      (r) => r.status === 'commit-first' || r.status === 'member-busy'
    )
    const notApplicableResults = gateResults.filter((r) => r.status === 'not-applicable')
    const anyReproModified = gateResults.some((r) => r.reproTestModifiedByFix === true)

    const at = new Date(this.now()).toISOString()
    const mergeGateResultsInDraft = (draftState: StageRunState): void => {
      draftState.status = priorStatus
      draftState.gateRun = null
      draftState.gateResults = gateResults
      if (anyReproModified) {
        draftState.reproTestModifiedByFix = true
      }
      for (const result of gateResults) {
        if (result.newCheckWrittenPaths && result.newCheckWrittenPaths.length > 0) {
          const existing = draftState.checkWrittenPaths[result.memberKey] ?? []
          const byPath = new Map(existing.map((entry) => [entry.path, entry]))
          for (const added of result.newCheckWrittenPaths) {
            byPath.set(added.path, added)
          }
          draftState.checkWrittenPaths[result.memberKey] = [...byPath.values()]
        }
      }
    }

    if (hasCheckError) {
      const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stage.id]
        if (!draftRun || draftRun.id !== run.id || !draftState) {
          return
        }
        mergeGateResultsInDraft(draftState)
        draftState.consecutiveCheckErrors += 1
        draft.activity.push({
          at,
          kind: 'stage-gate-failed',
          summary: `${stage.name} gate check error (${draftState.consecutiveCheckErrors})`,
          subject: stage.id
        })
        draftRun.updatedAt = at
      })
      const updatedState = updated.pipelineRun!.stages[stage.id]!
      this.emitSignal(
        workstreamId,
        'stage-gate-failed',
        `${stage.id}:${updatedState.round}`,
        `${stage.name} gate hit check error (${updatedState.consecutiveCheckErrors}): ${gateResults.map((r) => `${r.memberKey}: ${r.summary}`).join('; ')}`,
        false
      )
      if (updatedState.consecutiveCheckErrors >= 3) {
        const decision = await this.fileApprovalAndWait(workstreamId, run.id, stage, updatedState, {
          kind: 'check-errors',
          question: buildStageDecisionQuestion({
            kind: 'check-errors',
            stage,
            state: updatedState
          }),
          degradedFrom: [],
          memberKeys: gateResults.filter((r) => r.status === 'check-error').map((r) => r.memberKey)
        })
        return {
          outcome: 'gate-failed',
          workstream: this.deps.workstreams.get(workstreamId).workstream,
          gateResults,
          decision
        }
      }
      return { outcome: 'gate-failed', workstream: updated, gateResults }
    }

    if (hasFailed) {
      const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stage.id]
        if (!draftRun || draftRun.id !== run.id || !draftState) {
          return
        }
        mergeGateResultsInDraft(draftState)
        draftState.consecutiveCheckErrors = 0
        draftState.attempts += 1
        draft.activity.push({
          at,
          kind: 'stage-gate-failed',
          summary: `${stage.name} gate failed (attempt ${draftState.attempts})`,
          subject: stage.id
        })
        draftRun.updatedAt = at
      })
      const updatedState = updated.pipelineRun!.stages[stage.id]!
      const cap = effectiveAttempts(stage, updatedState)
      this.emitSignal(
        workstreamId,
        'stage-gate-failed',
        `${stage.id}:${updatedState.round}`,
        `${stage.name} gate failed (attempt ${updatedState.attempts} of ${cap}): ${gateResults.map((r) => `${r.memberKey}: ${r.summary}`).join('; ')}`,
        false
      )
      if (updatedState.attempts >= cap) {
        const decision = await this.fileApprovalAndWait(workstreamId, run.id, stage, updatedState, {
          kind: 'attempts-exhausted',
          question: buildStageDecisionQuestion({
            kind: 'attempts-exhausted',
            stage,
            state: updatedState,
            effectiveAttemptsCount: cap
          }),
          degradedFrom: [],
          memberKeys: gateResults.filter((r) => r.status === 'failed').map((r) => r.memberKey)
        })
        return {
          outcome: 'gate-failed',
          workstream: this.deps.workstreams.get(workstreamId).workstream,
          gateResults,
          decision
        }
      }
      return { outcome: 'gate-failed', workstream: updated, gateResults }
    }

    if (hasCommitFirstOrBusy) {
      const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stage.id]
        if (!draftRun || draftRun.id !== run.id || !draftState) {
          return
        }
        mergeGateResultsInDraft(draftState)
        draftRun.updatedAt = at
      })
      this.emitSignal(
        workstreamId,
        'stage-gate-failed',
        `${stage.id}:${state.round}`,
        `${stage.name} gate deferred: ${gateResults.map((r) => `${r.memberKey}: ${r.status}`).join('; ')}`,
        false
      )
      return { outcome: 'gate-failed', workstream: updated, gateResults }
    }

    // All applicable members passed. Compute lockedTest if test-fails-now.
    const lockedTest =
      stage.gate.kind === 'evidence' &&
      stage.gate.check === 'test-fails-now' &&
      state.declaredTest
        ? await this.buildLockedTestMetadata(workstream, run.id, stage.id, state.declaredTest)
        : null

    await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (!draftRun || draftRun.id !== run.id || !draftState) {
        return
      }
      mergeGateResultsInDraft(draftState)
      draftState.consecutiveCheckErrors = 0
      if (lockedTest) {
        draftState.lockedTest = lockedTest
      }
      draftRun.updatedAt = at
    })

    if (notApplicableResults.length > 0) {
      const degradedReasons = new Set<StageDecisionDegradedReason>()
      for (const result of notApplicableResults) {
        if (result.reason === 'folder-workspace') {
          degradedReasons.add('folder')
        } else if (result.reason === 'remote-host-unsupported') {
          degradedReasons.add('remote-host-unsupported')
        }
      }
      const degradedFrom = [...degradedReasons]
      const memberKeys = notApplicableResults.map((r) => r.memberKey)
      const latestState = this.deps.workstreams.get(workstreamId).workstream.pipelineRun!.stages[
        stage.id
      ]!
      const decision = await this.fileApprovalAndWait(workstreamId, run.id, stage, latestState, {
        kind: 'stage-approval',
        question: buildStageDecisionQuestion({
          kind: 'stage-approval',
          stage,
          state: latestState,
          degradedFrom,
          memberKeys,
          mergedHandoff: stage.handoffApproval
        }),
        degradedFrom,
        memberKeys
      })
      return {
        outcome: 'needs-decision',
        workstream: this.deps.workstreams.get(workstreamId).workstream,
        decision,
        gateResults
      }
    }

    this.emitSignal(
      workstreamId,
      'stage-gate-passed',
      `${stage.id}:${state.round}`,
      `${stage.name} gate passed`,
      false
    )
    return await this.finishStageGatePassed(workstreamId, stage, gateResults)
  }

  private async selectEvidenceGateMembers(
    workstream: Workstream,
    run: PipelineRun,
    stage: PipelineStage,
    state: StageRunState
  ): Promise<Member[]> {
    if (workstream.members.length === 0) {
      return [
        {
          hostId: workstream.ownerHostId,
          workspaceKey: workstream.home.workspaceKey,
          ownership: 'owned',
          repoIdentity: null,
          branch: null,
          addedAt: workstream.createdAt,
          addedBy: 'user'
        }
      ]
    }

    if (stage.gate.kind === 'evidence') {
      const targetKey =
        stage.gate.check === 'test-fails-now'
          ? state.declaredTest?.memberKey
          : stage.gate.check === 'fails-at-base-passes-now'
            ? (state.lockedTest?.memberKey ?? state.declaredTest?.memberKey)
            : undefined
      if (targetKey) {
        const matched = workstream.members.filter((m) => m.workspaceKey === targetKey)
        if (matched.length > 0) {
          return matched
        }
      }
    }

    let inspectedAnyMember = false
    const changedMembers: Member[] = []
    for (const member of workstream.members) {
      const startingCommit = state.startingCommitByMember[member.workspaceKey]
      if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
        const resolved = await this.deps.resolveLocalWorkspace(member.workspaceKey)
        if (!resolved) {
          changedMembers.push(member)
          continue
        }
        if (resolved.kind === 'folder') {
          inspectedAnyMember = true
          const hasAuthorship = (workstream.authorship?.[member.workspaceKey]?.length ?? 0) > 0
          const hasSession = Object.values(run.stages).some((s) =>
            s.sessions.some((b) => b.memberKey === member.workspaceKey)
          )
          if (hasAuthorship || hasSession) {
            changedMembers.push(member)
          }
          continue
        }
        const head = await this.readGitHead(resolved.path)
        const changedFiles = await this.readGitChangedFiles(resolved.path, workstream.branchBase)
        const diffNumstat = await this.readGitDiffNumstat(resolved.path, workstream.branchBase)
        const dirty = await this.readGitDirty(resolved.path)
        const gitStateUnreadable =
          head === null || dirty === null || (changedFiles === null && diffNumstat === null)
        if (gitStateUnreadable) {
          changedMembers.push(member)
          continue
        }
        inspectedAnyMember = true
        const changedByHead = Boolean(startingCommit && head !== startingCommit)
        const changedByDiff =
          (changedFiles !== null && changedFiles.length > 0) ||
          (diffNumstat !== null && diffNumstat > 0) ||
          dirty === true
        if (changedByHead || changedByDiff) {
          changedMembers.push(member)
        }
      } else if (this.deps.readPeerMemberState) {
        const peer = await this.deps
          .readPeerMemberState(member.hostId, member.workspaceKey, workstream.branchBase)
          .catch(() => null)
        if (!peer || !peer.head || peer.diffLines === null) {
          changedMembers.push(member)
          continue
        }
        inspectedAnyMember = true
        const changedByHead = Boolean(startingCommit && peer.head !== startingCommit)
        const changedByDiff = peer.diffLines > 0
        if (changedByHead || changedByDiff) {
          changedMembers.push(member)
        }
      } else {
        changedMembers.push(member)
      }
    }

    if (changedMembers.length > 0) {
      return changedMembers
    }
    return inspectedAnyMember ? [] : workstream.members
  }

  private async evaluateReviewerGate(
    workstream: Workstream,
    stage: PipelineStage,
    state: StageRunState
  ): Promise<{
    passed: boolean
    reason: string
    failedResults: MemberGateCheckResult[]
    relayedSummaries: string[]
    relayedMemberKeys: string[]
  }> {
    const memberKeys =
      workstream.members.length > 0 ? workstream.members.map((m) => m.workspaceKey) : ['_home_']
    const heads = await this.readHeadsForMembers(workstream, workstream.members)
    const relayedSummaries: string[] = []
    const relayedMemberKeys: string[] = []
    const failedResults: MemberGateCheckResult[] = []
    const failureReasons: string[] = []

    const pushFailure = (
      memberKey: string,
      status: MemberGateCheckResult['status'],
      summary: string
    ): void => {
      const hostId =
        workstream.members.find((m) => m.workspaceKey === memberKey)?.hostId ??
        workstream.ownerHostId
      failedResults.push({
        memberKey,
        hostId,
        status,
        summary,
        outputTail: null
      })
      failureReasons.push(summary)
    }

    for (const memberKey of memberKeys) {
      const matchingVerdicts = state.verdicts.filter(
        (v) => v.memberKey === memberKey && (stage.rounds === null || v.round === state.round)
      )
      const latest = matchingVerdicts.at(-1)
      if (!latest) {
        pushFailure(memberKey, 'failed', `No reviewer verdict recorded for ${memberKey}`)
        continue
      }
      if (latest.status !== 'pass') {
        pushFailure(memberKey, 'failed', `Latest verdict for ${memberKey} is ${latest.status}`)
        continue
      }

      const verdictBinding = state.sessions.findLast(
        (s) =>
          s.sessionId === latest.bySessionId &&
          s.role === 'check' &&
          (stage.rounds === null || s.round === latest.round)
      )
      const sessionTainted = state.sessions.some(
        (s) => s.sessionId === latest.bySessionId && s.taintedAsAuthor
      )
      if (
        latest.relayedBy === null &&
        (isAuthor(workstream, latest.bySessionId) || verdictBinding?.taintedAsAuthor || sessionTainted)
      ) {
        pushFailure(
          memberKey,
          'failed',
          `Verdict for ${memberKey} was recorded by an author session (${latest.bySessionId})`
        )
        continue
      }

      if (memberKey !== '_home_') {
        const busy =
          this.deps.gateRunner.lease.isHeld(memberKey) ||
          (await this.deps.isMemberBusy?.(memberKey)) === true
        if (busy) {
          pushFailure(
            memberKey,
            'member-busy',
            `Member ${memberKey} has an active gate or agent session.`
          )
          continue
        }

        const member = workstream.members.find((m) => m.workspaceKey === memberKey)
        if (!member || isLocalHostId(member.hostId, workstream.ownerHostId)) {
          const resolved = await this.deps.resolveLocalWorkspace(memberKey)
          if (resolved?.kind === 'git' && (await this.readGitDirty(resolved.path)) === true) {
            pushFailure(
              memberKey,
              'commit-first',
              `Commit or clean uncommitted changes in ${memberKey} before advancing.`
            )
            continue
          }
        } else if (this.deps.readPeerMemberState) {
          const peer = await this.deps
            .readPeerMemberState(member.hostId, member.workspaceKey)
            .catch(() => null)
          if (peer && isRemoteTreeFingerprintDirty(peer.treeFingerprint)) {
            pushFailure(
              memberKey,
              'commit-first',
              `Commit or clean uncommitted changes in ${memberKey} before advancing.`
            )
            continue
          }
        }
      }

      const currentHead = heads[memberKey]
      const verdictHead = latest.headByMember[memberKey]
      if (currentHead && verdictHead && currentHead !== verdictHead) {
        pushFailure(
          memberKey,
          'failed',
          `Verdict for ${memberKey} was recorded at ${verdictHead.slice(0, 8)}, but HEAD is now ${currentHead.slice(0, 8)}`
        )
        continue
      }
      if (latest.relayedBy === 'orchestrator') {
        relayedSummaries.push(`${memberKey}: ${latest.summary}`)
        relayedMemberKeys.push(memberKey)
      }
    }

    if (failedResults.length > 0) {
      return {
        passed: false,
        reason: failureReasons.join('; '),
        failedResults,
        relayedSummaries: [],
        relayedMemberKeys: []
      }
    }

    return {
      passed: true,
      reason: 'ok',
      failedResults: [],
      relayedSummaries,
      relayedMemberKeys
    }
  }

  private async fileApprovalAndWait(
    workstreamId: string,
    pipelineRunId: string,
    stage: PipelineStage,
    state: StageRunState,
    input: {
      kind: StageDecisionKind
      question: string
      degradedFrom: StageDecisionDegradedReason[]
      memberKeys: string[]
    }
  ): Promise<Decision> {
    const { decision } = await this.deps.decisions.fileForPipeline(workstreamId, {
      question: input.question,
      options: optionsForStageDecision(input.kind),
      stage: {
        kind: input.kind,
        pipelineRunId,
        stageId: stage.id,
        round: stage.rounds ? state.round : null,
        sessionId: null,
        skill: null,
        degradedFrom: input.degradedFrom,
        memberKeys: input.memberKeys
      }
    })
    await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (draftRun && draftRun.id === pipelineRunId && draftState) {
        draftState.status = 'waiting-on-you'
        draftRun.updatedAt = new Date(this.now()).toISOString()
      }
    })
    return decision
  }

  private async fileRoundCapDecision(
    workstream: Workstream,
    run: PipelineRun,
    stage: PipelineStage,
    state: StageRunState,
    round: number,
    memberKeys: string[],
    reason: 'cap' | 'no-progress'
  ): Promise<Decision> {
    const cap = effectiveRoundCap(stage, state)
    const question =
      reason === 'no-progress'
        ? `${stage.name} stopped at round ${round} (no progress): allow more rounds, accept, or stop?`
        : buildStageDecisionQuestion({
            kind: 'round-cap',
            stage,
            state,
            effectiveRoundsCount: cap
          })
    const { decision } = await this.deps.decisions.fileForPipeline(workstream.id, {
      question,
      options: optionsForStageDecision('round-cap'),
      stage: {
        kind: 'round-cap',
        pipelineRunId: run.id,
        stageId: stage.id,
        round,
        sessionId: null,
        skill: null,
        degradedFrom: [],
        memberKeys
      }
    })
    await this.deps.workstreams.mutate(workstream.id, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[stage.id]
      if (draftRun && draftRun.id === run.id && draftState) {
        draftState.status = 'waiting-on-you'
        draftRun.updatedAt = new Date(this.now()).toISOString()
      }
    })
    return decision
  }

  private async fileRelaunchesExhausted(
    workstream: Workstream,
    run: PipelineRun,
    stage: PipelineStage,
    state: StageRunState,
    memberKey: string | null
  ): Promise<Decision> {
    const cap = effectiveRelaunches(stage, state)
    const { decision } = await this.deps.decisions.fileForPipeline(workstream.id, {
      question: buildStageDecisionQuestion({
        kind: 'relaunches-exhausted',
        stage,
        state,
        effectiveRelaunchesCount: cap
      }),
      options: optionsForStageDecision('relaunches-exhausted'),
      stage: {
        kind: 'relaunches-exhausted',
        pipelineRunId: run.id,
        stageId: stage.id,
        round: stage.rounds ? state.round : null,
        sessionId: null,
        skill: null,
        degradedFrom: [],
        memberKeys: memberKey ? [memberKey] : []
      }
    })
    return decision
  }

  private planRoundAndRelaunch(args: {
    workstream: Workstream
    run: PipelineRun
    stage: PipelineStage
    state: StageRunState
    role: StageSessionRole
    memberKey: string | null
    explicitRelaunch: boolean
  }): {
    targetRound: number | null
    isRelaunch: boolean
    relaunchOfSessionId: string | null
    relaunchBudgetExhausted: boolean
    roundCapExceeded: boolean
    hasFailVerdictInRound: boolean
    roundCapDecisionOpen: boolean
  } {
    const { workstream, run, stage, state, role, memberKey, explicitRelaunch } = args
    const currentRound = stage.rounds ? Math.max(1, state.round) : null
    const roundCapDecisionOpen = Boolean(
      findUnsettledStageDecision(workstream, run.id, stage.id, 'round-cap')
    )

    if (!stage.rounds) {
      const unfinished = findUnfinishedEndedBinding(state, role, null, memberKey)
      const isRelaunch = explicitRelaunch || unfinished !== null
      const relaunchBudgetExhausted =
        isRelaunch && state.relaunches >= effectiveRelaunches(stage, state)
      return {
        targetRound: null,
        isRelaunch,
        relaunchOfSessionId: unfinished?.sessionId ?? null,
        relaunchBudgetExhausted,
        roundCapExceeded: false,
        hasFailVerdictInRound: false,
        roundCapDecisionOpen
      }
    }

    const cap = effectiveRoundCap(stage, state)
    if (stage.rounds.mode === 'check-then-fix') {
      const roundNow = currentRound ?? 1
      if (role === 'fix') {
        const unfinished = findUnfinishedEndedBinding(state, 'fix', roundNow, memberKey)
        const isRelaunch = explicitRelaunch || unfinished !== null
        const relaunchBudgetExhausted =
          isRelaunch && state.relaunches >= effectiveRelaunches(stage, state)
        const verdictKey = memberKey ?? '_home_'
        const hasFail = state.verdicts.some(
          (v) =>
            v.round === roundNow &&
            v.status === 'fail' &&
            (memberKey === null || v.memberKey === verdictKey)
        )
        return {
          targetRound: roundNow,
          isRelaunch,
          relaunchOfSessionId: unfinished?.sessionId ?? null,
          relaunchBudgetExhausted,
          roundCapExceeded: roundNow > cap,
          hasFailVerdictInRound: hasFail,
          roundCapDecisionOpen
        }
      }

      // role === 'check'
      const unfinished = findUnfinishedEndedBinding(state, 'check', roundNow, memberKey)
      const isRelaunch = explicitRelaunch || unfinished !== null
      const verdictKey = memberKey ?? '_home_'
      const alreadyHasVerdict = state.verdicts.some(
        (v) => v.round === roundNow && v.memberKey === verdictKey
      )
      const targetRound = isRelaunch ? roundNow : alreadyHasVerdict ? roundNow + 1 : roundNow
      const relaunchBudgetExhausted =
        isRelaunch && state.relaunches >= effectiveRelaunches(stage, state)
      return {
        targetRound,
        isRelaunch,
        relaunchOfSessionId: unfinished?.sessionId ?? null,
        relaunchBudgetExhausted,
        roundCapExceeded: targetRound > cap,
        hasFailVerdictInRound: false,
        roundCapDecisionOpen
      }
    }

    // single-agent mode
    const roundNow = currentRound ?? 1
    const unfinished = findUnfinishedEndedBinding(state, 'work', roundNow, memberKey)
    const isRelaunch = explicitRelaunch || unfinished !== null
    const roundAlreadyStarted =
      state.rounds.some((record) => record.round === roundNow) ||
      state.sessions.some((s) => s.role === 'work' && s.round === roundNow && s.memberKey === memberKey)
    const targetRound = isRelaunch ? roundNow : roundAlreadyStarted ? roundNow + 1 : roundNow
    const relaunchBudgetExhausted =
      isRelaunch && state.relaunches >= effectiveRelaunches(stage, state)
    return {
      targetRound,
      isRelaunch,
      relaunchOfSessionId: unfinished?.sessionId ?? null,
      relaunchBudgetExhausted,
      roundCapExceeded: targetRound > cap,
      hasFailVerdictInRound: false,
      roundCapDecisionOpen
    }
  }

  private async findMissingOutputs(
    workstream: Workstream,
    stage: PipelineStage,
    state: StageRunState
  ): Promise<{ key: string; path: string }[]> {
    let singleMemberPath: string | null = null
    if (workstream.members.length === 1) {
      const m = workstream.members[0]!
      if (isLocalHostId(m.hostId, workstream.ownerHostId)) {
        singleMemberPath = (await this.deps.resolveLocalWorkspace(m.workspaceKey))?.path ?? null
      }
    }
    const missing: { key: string; path: string }[] = []
    for (const spec of stage.outputs) {
      const declaredPath = state.outputs[spec.key] ?? spec.path
      const absPath = resolveOutputAbsolutePath(workstream, declaredPath, singleMemberPath)
      if (!(await this.fileExists(absPath))) {
        missing.push({ key: spec.key, path: declaredPath })
      }
    }
    return missing
  }

  private async buildLockedTestMetadata(
    workstream: Workstream,
    pipelineRunId: string,
    stageId: string,
    declaredTest: { memberKey: string; command: string; testFilePath: string }
  ) {
    const member = workstream.members.find((m) => m.workspaceKey === declaredTest.memberKey)
    const hostId = member?.hostId ?? workstream.ownerHostId
    let commitOid = 'unborn'
    if (isLocalHostId(hostId, workstream.ownerHostId)) {
      const resolved = await this.deps.resolveLocalWorkspace(declaredTest.memberKey)
      if (resolved?.kind === 'git') {
        commitOid = (await this.readGitHead(resolved.path)) ?? 'unborn'
      } else if (resolved?.kind === 'folder') {
        commitOid = 'folder'
      }
    } else if (this.deps.readPeerMemberState) {
      const peerState = await this.deps
        .readPeerMemberState(hostId, declaredTest.memberKey)
        .catch(() => null)
      commitOid = peerState?.head || 'unknown'
    }

    let contentsSha256: string | null = null
    if (this.deps.readLockedTestSha) {
      contentsSha256 = await this.deps.readLockedTestSha({
        workstreamId: workstream.id,
        pipelineRunId,
        stageId
      })
    } else if (this.deps.userDataDir) {
      const lockedPath = new PipelineLockedTests(this.deps.userDataDir).pathFor(
        workstream.id,
        pipelineRunId,
        stageId
      )
      const utf8 = await readFile(lockedPath, 'utf8').catch(() => null)
      if (utf8 !== null) {
        contentsSha256 = sha256Hex(utf8)
      }
    }

    return {
      memberKey: declaredTest.memberKey,
      hostId,
      command: declaredTest.command,
      testFilePath: declaredTest.testFilePath,
      commitOid,
      contentsSha256: contentsSha256 ?? sha256Hex(`${declaredTest.command}\0${declaredTest.testFilePath}`)
    }
  }

  private async readHeadsForMembers(
    workstream: Workstream,
    members: readonly Member[]
  ): Promise<Record<string, string>> {
    const heads: Record<string, string> = {}
    for (const member of members) {
      if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
        const resolved = await this.deps.resolveLocalWorkspace(member.workspaceKey)
        if (resolved?.kind === 'git') {
          const head = await this.readGitHead(resolved.path)
          if (head) {
            heads[member.workspaceKey] = head
          }
        }
      } else if (this.deps.readPeerMemberState) {
        const peerState = await this.deps
          .readPeerMemberState(member.hostId, member.workspaceKey)
          .catch(() => null)
        if (peerState?.head) {
          heads[member.workspaceKey] = peerState.head
        }
      }
    }
    return heads
  }

  private async collectMemberFingerprints(
    workstream: Workstream,
    members: readonly Member[]
  ): Promise<Record<string, string>> {
    const fingerprints: Record<string, string> = {}
    for (const member of members) {
      if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
        const resolved = await this.deps.resolveLocalWorkspace(member.workspaceKey)
        if (resolved?.kind === 'git') {
          const fp = await this.readTreeFingerprint(resolved.path)
          if (fp) {
            fingerprints[member.workspaceKey] = fp
          }
        }
      } else if (this.deps.readPeerMemberState) {
        const peerState = await this.deps
          .readPeerMemberState(member.hostId, member.workspaceKey)
          .catch(() => null)
        if (peerState?.treeFingerprint) {
          fingerprints[member.workspaceKey] = peerState.treeFingerprint
        }
      }
    }
    return fingerprints
  }

  private resolveLaunchMember(
    workstream: Workstream,
    memberWorkspaceKey: string | undefined,
    memberHostId: string | undefined
  ): Member | null {
    if (memberWorkspaceKey === undefined) {
      return workstream.members.length === 1 ? workstream.members[0]! : null
    }
    const found = workstream.members.find(
      (member) =>
        member.workspaceKey === memberWorkspaceKey &&
        (memberHostId === undefined || member.hostId === memberHostId)
    )
    if (!found) {
      throw workstreamError(
        'worker_not_member',
        `Workspace "${memberWorkspaceKey}" is not a member of this workstream.`
      )
    }
    return found
  }

  private resolveWorkstreamId(id: string | undefined, caller: PipelineCaller): string {
    if (id !== undefined) {
      return id
    }
    if (caller.agentSessionId === null) {
      throw workstreamError(
        'workstream_not_found',
        'No workstream id was provided and caller has no verified session.'
      )
    }
    if (this.deps.workstreams.resolveId) {
      try {
        return this.deps.workstreams.resolveId(undefined, caller)
      } catch {
        // Fall through to stage session binding lookup
      }
    }
    const fromStage = this.deps.workstreams.resolveStageSessionWorkstreamId?.(caller.agentSessionId)
    if (fromStage) {
      return fromStage
    }
    throw workstreamError(
      'workstream_not_found',
      `Session ${caller.agentSessionId} does not belong to an active workstream.`
    )
  }

  /** Resolves an active workstream id for any bound stage session when `id` is omitted (async variant). */
  async resolveWorkstreamIdForCaller(id: string | undefined, caller: PipelineCaller): Promise<string> {
    if (id !== undefined) {
      return id
    }
    if (caller.agentSessionId === null) {
      throw workstreamError(
        'workstream_not_found',
        'No workstream id was provided and caller has no verified session.'
      )
    }
    for (const activeId of await this.deps.workstreams.activeIds()) {
      const { workstream } = this.deps.workstreams.get(activeId)
      if (
        workstream.orchestrator.agentSessionId === caller.agentSessionId ||
        workstream.liaison?.agentSessionId === caller.agentSessionId
      ) {
        return activeId
      }
      const run = workstream.pipelineRun
      if (run) {
        for (const state of Object.values(run.stages)) {
          if (state.sessions.some((s) => s.sessionId === caller.agentSessionId)) {
            return activeId
          }
        }
      }
    }
    throw workstreamError(
      'workstream_not_found',
      `Session ${caller.agentSessionId} does not belong to an active workstream.`
    )
  }

  private async requireValidPipeline(pipelineId: string): Promise<PipelineLibraryEntry> {
    const entry = await this.deps.pipelines.get(pipelineId)
    if (!entry.valid || !entry.definition) {
      throw workstreamError('pipeline_invalid', `Pipeline "${pipelineId}" is invalid.`, {
        issues: entry.issues
      })
    }
    return entry
  }

  private assertOrchestrator(workstream: Workstream, caller: PipelineCaller): void {
    if (
      caller.agentSessionId === null ||
      workstream.orchestrator.agentSessionId !== caller.agentSessionId
    ) {
      throw workstreamError(
        'caller_not_allowed',
        'Only the workstream orchestrator can perform this action.'
      )
    }
  }

  private requireActiveStage(
    workstream: Workstream,
    stageId: string | undefined
  ): { run: PipelineRun; stage: PipelineStage; state: StageRunState } {
    if (workstream.archivedAt !== null) {
      throw workstreamError('workstream_archived', 'This workstream is archived.')
    }
    const run = workstream.pipelineRun
    if (!run || run.status !== 'running') {
      throw workstreamError('pipeline_not_active', 'Workstream has no running pipeline.')
    }
    const targetId = stageId ?? run.currentStageId
    if (!targetId) {
      throw workstreamError('stage_not_found', 'No current stage is active.')
    }
    const found = findStageAndState(run, targetId)
    if (!found) {
      throw workstreamError('stage_not_found', `Stage "${targetId}" not found.`)
    }
    if (run.currentStageId !== targetId) {
      throw workstreamError(
        'stage_not_open',
        `Stage "${targetId}" is not the current stage (${run.currentStageId ?? 'none'}).`
      )
    }
    return { run, stage: found.stage, state: found.state }
  }

  private async appendVerdictRefused(
    workstreamId: string,
    stageId: string | undefined,
    reason: string
  ): Promise<void> {
    const at = new Date(this.now()).toISOString()
    try {
      await this.deps.workstreams.mutate(workstreamId, (draft) => {
        draft.activity.push({
          at,
          kind: 'stage-verdict-refused',
          summary: reason,
          subject: stageId ?? null
        })
      })
    } catch {
      // Best-effort activity recording when workstream exists.
    }
  }

  private async refuseTaintedCheckVerdict(args: {
    workstreamId: string
    stageId: string
    sessionId: string
    isRoundStage: boolean
    activitySummary: string
    errorMessage: string
  }): Promise<never> {
    const atRefused = new Date(this.now()).toISOString()
    await this.deps.workstreams.mutate(args.workstreamId, (draft) => {
      const draftRun = draft.pipelineRun
      const draftState = draftRun?.stages[args.stageId]
      const draftBinding = draftState?.sessions.findLast(
        (s) =>
          s.sessionId === args.sessionId &&
          s.role === 'check' &&
          s.endedAt === null &&
          (!args.isRoundStage || s.round === draftState.round)
      )
      if (draftBinding) {
        draftBinding.taintedAsAuthor = true
      }
      draft.activity.push({
        at: atRefused,
        kind: 'stage-verdict-refused',
        summary: args.activitySummary,
        subject: args.stageId
      })
    })
    throw workstreamError('verdict_from_author', args.errorMessage)
  }

  private undoPreviousOptionEffects(
    stage: PipelineStage,
    state: StageRunState,
    decisionId: string,
    previousOptionId: string | null
  ): void {
    if (previousOptionId === 'more-rounds') {
      state.extraRounds = Math.max(0, state.extraRounds - 1)
    } else if (previousOptionId === 'keep-trying') {
      const inc = stage.gate.kind === 'evidence' ? stage.gate.attempts : 3
      state.extraAttempts = Math.max(0, state.extraAttempts - inc)
    } else if (previousOptionId === 'allow-more') {
      const inc = Math.max(1, stage.limits.relaunches)
      state.extraRelaunches = Math.max(0, state.extraRelaunches - inc)
    } else if (previousOptionId === 'prompt-only') {
      state.allowPromptOnly = false
    } else if (previousOptionId === 'relax' || previousOptionId?.startsWith('allow:')) {
      for (const role of ['work', 'check', 'fix'] as const) {
        if (state.castOverrides[role]?.decisionId === decisionId) {
          delete state.castOverrides[role]
        }
      }
    }
  }

  private buildTransitionEffects(
    draft: Workstream,
    decision: Decision,
    stage: PipelineStage,
    stageState: StageRunState,
    transition: StageOutcomeTransition,
    choice: UserAnswer,
    at: string,
    extraStopIds: string[] = [],
    extraWithdrawn: { askId: string | null; batchId: string | null }[] = []
  ): PipelineEffect[] {
    const effects: PipelineEffect[] = []
    const run = draft.pipelineRun!

    const allWithdrawn = [...extraWithdrawn]
    if (transition.withdrawOtherRunDecisions) {
      allWithdrawn.push(
        ...withdrawDecisionsInDraft(
          draft,
          (candidate) =>
            candidate.id !== decision.id && candidate.stage?.pipelineRunId === run.id,
          'Withdrawn: pipeline stopped',
          at
        )
      )
    }

    const stopSet = new Set([...extraStopIds, ...transition.stopSessionIds])
    if (stopSet.size > 0) {
      for (const s of Object.values(run.stages)) {
        for (const binding of s.sessions) {
          if (stopSet.has(binding.sessionId) && binding.endedAt === null) {
            binding.endedAt = at
          }
        }
      }
      effects.push({ kind: 'stop-sessions', sessionIds: [...stopSet] })
    }

    if (allWithdrawn.length > 0) {
      effects.push({
        kind: 'retire-withdrawn',
        workstream: structuredClone(draft),
        withdrawn: allWithdrawn
      })
    }

    if (transition.resetTimersForSessionId) {
      effects.push({ kind: 'reset-timers', sessionId: transition.resetTimersForSessionId })
    }

    if (transition.relaunchSessionId) {
      effects.push({
        kind: 'relaunch-notice',
        stageId: stage.id,
        sessionId: transition.relaunchSessionId
      })
    }

    if (transition.forwardAnswerToWorkerSessionId) {
      effects.push({
        kind: 'forward-worker-answer',
        sessionId: transition.forwardAnswerToWorkerSessionId,
        answer: choice
      })
    }

    for (const signalKind of transition.signals) {
      const subject =
        signalKind === 'pipeline-stopped'
          ? run.id
          : signalKind === 'stage-decision-settled'
            ? decision.id
            : `${stage.id}:${stageState.round}`
      const summary =
        signalKind === 'stage-decision-settled'
          ? transition.notifyOrchestratorText ??
            `Stage decision settled (${decision.stage?.kind}): ${choice.label}`
          : signalKind === 'pipeline-stopped'
            ? `Pipeline "${run.definition.name}" stopped`
            : `${stage.name}: ${signalKind}`
      effects.push({
        kind: 'signal',
        signalKind,
        subject,
        summary,
        toLiaison: isLiaisonPipelineSignal(signalKind)
      })
    }

    if (transition.openNextStageAfterStageId) {
      effects.push({
        kind: 'advance-after-stage',
        stageId: transition.openNextStageAfterStageId
      })
    }

    return effects
  }

  private emitSignal(
    workstreamId: string,
    kind: PipelineSignalKind,
    subject: string,
    summary: string,
    allowLiaison: boolean
  ): void {
    const signal: WorkstreamSignal = { kind, subject, summary }
    this.deps.signal(workstreamId, signal, 'orchestrator')
    if (allowLiaison && isLiaisonPipelineSignal(kind)) {
      this.deps.signal(workstreamId, signal, 'liaison')
    }
  }
}
