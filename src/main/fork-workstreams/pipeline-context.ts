import { randomBytes } from 'node:crypto'
import { optionsForStageDecision } from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import {
  effectiveRelaunches,
  effectiveRoundCap,
  type EnabledAgentDescriptor,
  type SkillAvailabilityLookup
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { WorkstreamPipelineDecisionParams } from './workstream-decisions'
import type {
  PeerMemberState,
  PipelineLibraryEntry,
  PipelineRun,
  PipelineSignalKind,
  PipelineStage,
  StageRunState,
  StageSessionRole
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { TuiAgent } from '../../shared/tui-agent'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { PipelineGateRunner, ResolvedLocalWorkspace } from './pipeline-gate-runner'
import { isLocalHostId } from './pipeline-git-readers'
import {
  buildStageDecisionQuestion,
  findStageAndState,
  LIAISON_PIPELINE_SIGNAL_KINDS,
  type PipelineCaller
} from './pipeline-stage-helpers'
import type { UserAnswer } from './workstream-decision-records'
import { workstreamError } from './workstream-escalation-port'
import type { WorkstreamSignal } from './workstream-service-ports'

export type PipelineEffect =
  | { kind: 'advance-after-stage'; stageId: string }
  | { kind: 'stop-sessions'; sessionIds: string[] }
  | {
      kind: 'retire-withdrawn'
      workstream: Workstream
      withdrawn: { decisionId: string; askId: string | null; batchId: string | null }[]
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
  signal(workstreamId: string, signal: WorkstreamSignal, target?: 'orchestrator' | 'liaison'): void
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
    withdrawn: readonly { decisionId: string; askId: string | null; batchId: string | null }[]
  ) => void | Promise<void>
  forwardWorkerAnswer?: (sessionId: string, answer: UserAnswer) => void | Promise<void>
  onTimersReset?: (workstreamId: string, sessionId: string) => void
  onSessionStopped?: (workstreamId: string, sessionId: string) => void
  onPipelineCompleted?: (workstreamId: string) => void
  now?: () => number
}

export type PipelineRuntimeContext = {
  deps: WorkstreamPipelinesDeps
  inFlightAdvances: Set<string>
  roundStartHeadByRoundKey: Map<string, Record<string, string>>
  checkStartHeadBySession: Map<string, Record<string, string>>
  now: () => number
  readGitHead: (directory: string) => Promise<string | null>
  readTreeFingerprint: (directory: string) => Promise<string | null>
  readGitDirty: (directory: string) => Promise<boolean | null>
  readGitDiffNumstat: (directory: string, base: string) => Promise<number | null>
  readGitChangedFiles: (directory: string, base: string) => Promise<string[] | null>
  runShellSkipCondition: (args: {
    cwd: string
    command: string
    localMemberPaths: readonly string[]
    timeoutMs: number
  }) => Promise<number | null>
  fileExists: (absPath: string) => Promise<boolean>
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function roundStartKey(runId: string, stageId: string, round: number): string {
  return `${runId}:${stageId}:${round}`
}

export function createUlid(nowMs: number): string {
  let time = ''
  let remaining = nowMs
  for (let index = 0; index < 10; index += 1) {
    time = CROCKFORD.charAt(remaining % 32) + time
    remaining = Math.floor(remaining / 32)
  }
  const random = Array.from(randomBytes(16), (byte) => CROCKFORD.charAt(byte % 32)).join('')
  return `${time}${random}`
}

export function isLiaisonPipelineSignal(
  kind: PipelineSignalKind
): kind is keyof typeof LIAISON_PIPELINE_SIGNAL_KINDS {
  return Object.hasOwn(LIAISON_PIPELINE_SIGNAL_KINDS, kind)
}

export function emitSignal(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  kind: PipelineSignalKind,
  subject: string,
  summary: string,
  allowLiaison: boolean
): void {
  const signal: WorkstreamSignal = { kind, subject, summary }
  ctx.deps.signal(workstreamId, signal, 'orchestrator')
  if (allowLiaison && isLiaisonPipelineSignal(kind)) {
    ctx.deps.signal(workstreamId, signal, 'liaison')
  }
}

export function resolveWorkstreamId(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  caller: PipelineCaller
): string {
  if (id !== undefined) {
    return id
  }
  if (caller.agentSessionId === null) {
    throw workstreamError(
      'workstream_not_found',
      'No workstream id was provided and caller has no verified session.'
    )
  }
  if (ctx.deps.workstreams.resolveId) {
    try {
      return ctx.deps.workstreams.resolveId(undefined, caller)
    } catch {
      // Fall through to stage session binding lookup
    }
  }
  const fromStage = ctx.deps.workstreams.resolveStageSessionWorkstreamId?.(caller.agentSessionId)
  if (fromStage) {
    return fromStage
  }
  throw workstreamError(
    'workstream_not_found',
    `Session ${caller.agentSessionId} does not belong to an active workstream.`
  )
}

export async function resolveWorkstreamIdForCaller(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  caller: PipelineCaller
): Promise<string> {
  if (id !== undefined) {
    return id
  }
  if (caller.agentSessionId === null) {
    throw workstreamError(
      'workstream_not_found',
      'No workstream id was provided and caller has no verified session.'
    )
  }
  for (const activeId of await ctx.deps.workstreams.activeIds()) {
    const { workstream } = ctx.deps.workstreams.get(activeId)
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

export function assertOrchestrator(workstream: Workstream, caller: PipelineCaller): void {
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

// An awaited gate can outlive its run. Apply the same check in the
// serialized mutation, and on fresh reads used to open subsequent stages.
export function bindAdvanceToRun(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  runId: string
): PipelineRuntimeContext {
  const source = ctx.deps.workstreams
  const check = (record: Workstream) => {
    if (
      record.id === workstreamId &&
      (record.pipelineRun?.id !== runId || record.archivedAt !== null)
    ) {
      throw workstreamError('pipeline_not_active', 'The pipeline changed during this gate.')
    }
  }
  return {
    ...ctx,
    deps: {
      ...ctx.deps,
      workstreams: {
        ...source,
        activeIds: () => source.activeIds(),
        get(id) {
          const value = source.get(id)
          check(value.workstream)
          return value
        },
        mutate(id, change) {
          return source.mutate(id, (draft) => {
            check(draft)
            change(draft)
          })
        }
      }
    }
  }
}

export function requireActiveStage(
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

export async function readHeadsForMembers(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  members: readonly Member[]
): Promise<Record<string, string>> {
  const heads: Record<string, string> = {}
  for (const member of members) {
    if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
      const resolved = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
      if (resolved?.kind === 'git') {
        const head = await ctx.readGitHead(resolved.path)
        if (head) {
          heads[member.workspaceKey] = head
        }
      }
    } else if (ctx.deps.readPeerMemberState) {
      const peerState = await ctx.deps
        .readPeerMemberState(member.hostId, member.workspaceKey)
        .catch(() => null)
      if (peerState?.head) {
        heads[member.workspaceKey] = peerState.head
      }
    }
  }
  return heads
}

export async function collectMemberFingerprints(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  members: readonly Member[]
): Promise<Record<string, string>> {
  const fingerprints: Record<string, string> = {}
  for (const member of members) {
    if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
      const resolved = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
      if (resolved?.kind === 'git') {
        const fp = await ctx.readTreeFingerprint(resolved.path)
        if (fp) {
          fingerprints[member.workspaceKey] = fp
        }
      }
    } else if (ctx.deps.readPeerMemberState) {
      const peerState = await ctx.deps
        .readPeerMemberState(member.hostId, member.workspaceKey)
        .catch(() => null)
      if (peerState?.treeFingerprint) {
        fingerprints[member.workspaceKey] = peerState.treeFingerprint
      }
    }
  }
  return fingerprints
}

export async function fileRoundCapDecision(
  ctx: PipelineRuntimeContext,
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
  const { decision } = await ctx.deps.decisions.fileForPipeline(workstream.id, {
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
  await ctx.deps.workstreams.mutate(workstream.id, (draft) => {
    const draftRun = draft.pipelineRun
    const draftState = draftRun?.stages[stage.id]
    if (draftRun && draftRun.id === run.id && draftState) {
      draftState.status = 'waiting-on-you'
      draftRun.updatedAt = new Date(ctx.now()).toISOString()
    }
  })
  return decision
}

export async function fileRelaunchesExhausted(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  run: PipelineRun,
  stage: PipelineStage,
  state: StageRunState,
  memberKey: string | null
): Promise<Decision> {
  const cap = effectiveRelaunches(stage, state)
  const { decision } = await ctx.deps.decisions.fileForPipeline(workstream.id, {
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
