import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  evaluateSkipConditionResult,
  nextNonSkippedHandoff,
  type SkipConditionFacts
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  LockedTest,
  PeerMemberState,
  PipelineDefinition,
  PipelineLiaisonSignalKind,
  PipelineRun,
  PipelineStage,
  StageDecisionKind,
  StageRunState,
  StageSessionBinding,
  StageSessionRole
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { gitExecFileAsync } from '../git/runner'
import type { ResolvedLocalWorkspace } from './pipeline-gate-runner'
import type { WorkstreamCaller } from './workstream-escalation-port'

export type PipelineCaller = WorkstreamCaller & {
  userTransport?: boolean
}
export type StageBriefContext = {
  resolvedInputs: Record<string, string | null>
  missingInputs: string[]
  previousHandoff: string | null
}

const SKIP_SHELL_TIMEOUT_MS = 30_000

export const LIAISON_PIPELINE_SIGNAL_KINDS: Record<PipelineLiaisonSignalKind, true> = {
  'pipeline-applied': true,
  'pipeline-switched': true,
  'pipeline-complete': true,
  'pipeline-stopped': true,
  'stage-passed': true,
  'stage-skipped': true,
  'stage-orchestrator-unresponsive': true
}

export function createEmptyStageState(stageId: string): StageRunState {
  return {
    stageId,
    status: 'waiting',
    round: 0,
    attempts: 0,
    relaunches: 0,
    consecutiveCheckErrors: 0,
    extraRounds: 0,
    extraAttempts: 0,
    extraRelaunches: 0,
    castOverrides: {},
    allowPromptOnly: false,
    startingCommitByMember: {},
    sessions: [],
    rounds: [],
    verdicts: [],
    gateResults: [],
    gateRun: null,
    checkWrittenPaths: {},
    declaredTest: null,
    lockedTest: null,
    reproTestModifiedByFix: false,
    outputs: {},
    handoffNote: null,
    passedBy: null,
    skippedBy: null,
    skipReason: null,
    openedAt: null,
    finishedAt: null
  }
}

export function createPipelineRunRecord(args: {
  runId: string
  definition: PipelineDefinition
  startStageId: string
  oldRun: PipelineRun | null
  at: string
  isSwitch: boolean
}): PipelineRun {
  const { runId, definition, startStageId, oldRun, at, isSwitch } = args
  const startIndex = definition.stages.findIndex((stage) => stage.id === startStageId)
  const stages: Record<string, StageRunState> = {}
  const oldPassedByName = new Map<string, StageRunState>()

  if (isSwitch && oldRun) {
    for (const oldStage of oldRun.definition.stages) {
      const oldState = oldRun.stages[oldStage.id]
      if (oldState?.status === 'passed') {
        oldPassedByName.set(oldStage.name, oldState)
      }
    }
  }

  for (let index = 0; index < definition.stages.length; index += 1) {
    const stage = definition.stages[index]!
    const state = createEmptyStageState(stage.id)
    if (index < startIndex) {
      const matchedPassed = oldPassedByName.get(stage.name)
      if (matchedPassed) {
        state.status = 'passed'
        state.passedBy = matchedPassed.passedBy ?? 'gate'
        state.handoffNote = matchedPassed.handoffNote
        state.outputs = { ...matchedPassed.outputs }
        state.lockedTest = matchedPassed.lockedTest ? { ...matchedPassed.lockedTest } : null
        state.declaredTest = matchedPassed.declaredTest ? { ...matchedPassed.declaredTest } : null
        state.reproTestModifiedByFix = matchedPassed.reproTestModifiedByFix
        state.openedAt = matchedPassed.openedAt
        state.finishedAt = matchedPassed.finishedAt ?? at
      } else {
        state.status = 'skipped'
        state.skippedBy = 'user'
        state.skipReason = isSwitch
          ? 'Skipped when switching pipeline'
          : 'Skipped when applying pipeline'
        state.finishedAt = at
      }
    }
    stages[stage.id] = state
  }

  return {
    id: runId,
    pipelineId: definition.id,
    definition: structuredClone(definition),
    status: 'running',
    currentStageId: startStageId,
    stages,
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    appliedAt: at,
    updatedAt: at
  }
}

export function findCarriedOverLockedTests(
  oldRun: PipelineRun | null,
  definition: PipelineDefinition,
  startStageId: string
): { oldStageId: string; newStageId: string; lockedTest: LockedTest }[] {
  if (!oldRun) {
    return []
  }
  const startIndex = definition.stages.findIndex((stage) => stage.id === startStageId)
  if (startIndex <= 0) {
    return []
  }
  const oldPassedByName = new Map<string, StageRunState>()
  for (const oldStage of oldRun.definition.stages) {
    const oldState = oldRun.stages[oldStage.id]
    if (oldState?.status === 'passed') {
      oldPassedByName.set(oldStage.name, oldState)
    }
  }
  const carried: { oldStageId: string; newStageId: string; lockedTest: LockedTest }[] = []
  for (let index = 0; index < startIndex; index += 1) {
    const stage = definition.stages[index]!
    const matchedPassed = oldPassedByName.get(stage.name)
    if (matchedPassed?.lockedTest) {
      carried.push({
        oldStageId: matchedPassed.stageId,
        newStageId: stage.id,
        lockedTest: { ...matchedPassed.lockedTest }
      })
    }
  }
  return carried
}

export function isLocalHostId(hostId: string, ownerHostId: string): boolean {
  return hostId === LOCAL_EXECUTION_HOST_ID || hostId === ownerHostId
}

export function findStageAndState(
  run: PipelineRun,
  stageId: string
): { stage: PipelineStage; state: StageRunState; index: number } | null {
  const index = run.definition.stages.findIndex((candidate) => candidate.id === stageId)
  if (index === -1) {
    return null
  }
  const stage = run.definition.stages[index]!
  const state = run.stages[stage.id]
  if (!state) {
    return null
  }
  return { stage, state, index }
}

export function resolveStageInputsContext(run: PipelineRun, stage: PipelineStage): StageBriefContext {
  const resolvedInputs: Record<string, string | null> = {}
  const missingInputs: string[] = []

  for (const ref of stage.inputs) {
    const srcState = run.stages[ref.stageId]
    const value = srcState?.outputs[ref.output] ?? null
    const key = `${ref.stageId}.${ref.output}`
    resolvedInputs[key] = value
    if (value === null) {
      missingInputs.push(key)
    }
  }

  let previousHandoff = nextNonSkippedHandoff(run, stage.id)
  if (stage.id === 'review' || stage.gate.kind === 'reviewer') {
    const modified = Object.values(run.stages).some((entry) => entry.reproTestModifiedByFix)
    if (modified) {
      const note = 'Note: Fix modified the locked reproduction test file.'
      previousHandoff = previousHandoff ? `${previousHandoff}\n\n${note}` : note
    }
  }

  return { resolvedInputs, missingInputs, previousHandoff }
}

export function findPriorLockedTest(run: PipelineRun, beforeStageId: string): LockedTest | null {
  const beforeIndex = run.definition.stages.findIndex((stage) => stage.id === beforeStageId)
  const limit = beforeIndex === -1 ? run.definition.stages.length : beforeIndex
  for (let i = limit - 1; i >= 0; i -= 1) {
    const stage = run.definition.stages[i]!
    const state = run.stages[stage.id]
    if (state && state.status !== 'skipped' && state.lockedTest) {
      return { ...state.lockedTest }
    }
  }
  return null
}

export function findContinueSessionCandidate(args: {
  run: PipelineRun
  stage: PipelineStage
  stageState: StageRunState
  role: StageSessionRole
  memberKey: string | null
  ownerHostId: string
  agent: string
  model: string | null
}): StageSessionBinding | null {
  const { run, stage, stageState, role, memberKey, ownerHostId, agent, model } = args
  const matches = (binding: StageSessionBinding): boolean =>
    (binding.role === 'work' || binding.role === 'fix') &&
    binding.endedAt === null &&
    isLocalHostId(binding.hostId, ownerHostId) &&
    binding.surface === 'chat' &&
    binding.agent === agent &&
    binding.model === model &&
    (memberKey === null || binding.memberKey === null || binding.memberKey === memberKey)

  if (role === 'fix' && stage.rounds?.mode === 'check-then-fix' && stage.rounds.fix?.continueSession) {
    for (let i = stageState.sessions.length - 1; i >= 0; i -= 1) {
      const candidate = stageState.sessions[i]!
      if (candidate.role === 'fix' && matches(candidate)) {
        return candidate
      }
    }
  }

  if (!stage.continueSession && !(role === 'fix' && stage.rounds?.fix?.continueSession)) {
    return null
  }

  const beforeIndex = run.definition.stages.findIndex((candidate) => candidate.id === stage.id)
  const start = beforeIndex === -1 ? run.definition.stages.length - 1 : beforeIndex - 1
  for (let i = start; i >= 0; i -= 1) {
    const prevStage = run.definition.stages[i]!
    const prevState = run.stages[prevStage.id]
    if (!prevState || prevState.status === 'skipped') {
      continue
    }
    for (let j = prevState.sessions.length - 1; j >= 0; j -= 1) {
      const candidate = prevState.sessions[j]!
      if (matches(candidate)) {
        return candidate
      }
    }
    return null
  }
  return null
}

export function hasBindingRecordedRoundResult(
  stageState: StageRunState,
  binding: StageSessionBinding
): boolean {
  if (binding.role === 'check') {
    const memberKey = binding.memberKey ?? '_home_'
    return stageState.verdicts.some(
      (verdict) =>
        verdict.bySessionId === binding.sessionId ||
        (verdict.round === binding.round &&
          verdict.memberKey === memberKey &&
          verdict.relayedBy === 'orchestrator')
    )
  }
  if (binding.role === 'work' && binding.round !== null) {
    return stageState.rounds.some((record) => record.round > (binding.round ?? 0))
  }
  return false
}

export function findUnfinishedEndedBinding(
  stageState: StageRunState,
  role: StageSessionRole,
  round: number | null,
  memberKey: string | null
): StageSessionBinding | null {
  for (let i = stageState.sessions.length - 1; i >= 0; i -= 1) {
    const binding = stageState.sessions[i]!
    if (
      binding.role === role &&
      binding.round === round &&
      binding.memberKey === memberKey &&
      binding.endedAt !== null &&
      !hasBindingRecordedRoundResult(stageState, binding)
    ) {
      return binding
    }
  }
  return null
}

export function findUnsettledStageDecision(
  workstream: Workstream,
  pipelineRunId: string,
  stageId: string,
  kind: StageDecisionKind
) {
  return (workstream.decisions ?? []).find(
    (decision) =>
      decision.state !== 'settled' &&
      decision.stage?.pipelineRunId === pipelineRunId &&
      decision.stage.stageId === stageId &&
      decision.stage.kind === kind
  )
}

export async function defaultFileExists(absPath: string): Promise<boolean> {
  try {
    await stat(absPath)
    return true
  } catch {
    return false
  }
}

export async function defaultReadGitHead(directory: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', 'HEAD'], { cwd: directory })
    return stdout.trim() || null
  } catch {
    return null
  }
}

export async function defaultReadTreeFingerprint(directory: string): Promise<string | null> {
  try {
    const [{ stdout: statusOut }, head] = await Promise.all([
      gitExecFileAsync(['status', '--porcelain=v1', '--untracked-files=all'], { cwd: directory }),
      defaultReadGitHead(directory)
    ])
    const statusHash = createHash('sha256').update(statusOut, 'utf8').digest('hex')
    return `${head ?? 'unborn'}:${statusHash}`
  } catch {
    return null
  }
}

export async function defaultReadGitDirty(directory: string): Promise<boolean | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['status', '--porcelain=v1', '--untracked-files=all'],
      { cwd: directory }
    )
    return stdout.trim().length > 0
  } catch {
    return null
  }
}

export async function defaultReadGitDiffNumstat(
  directory: string,
  base: string
): Promise<number | null> {
  try {
    const { stdout } = await gitExecFileAsync(['diff', '--numstat', `${base}...HEAD`], {
      cwd: directory
    })
    let total = 0
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) {
        continue
      }
      const [addedRaw, deletedRaw] = trimmed.split('\t')
      const added = Number(addedRaw)
      const deleted = Number(deletedRaw)
      if (Number.isFinite(added)) {
        total += added
      }
      if (Number.isFinite(deleted)) {
        total += deleted
      }
    }
    return total
  } catch {
    return null
  }
}

export async function defaultReadGitChangedFiles(
  directory: string,
  base: string
): Promise<string[] | null> {
  try {
    const { stdout } = await gitExecFileAsync(['diff', '--name-only', `${base}...HEAD`], {
      cwd: directory
    })
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  } catch {
    return null
  }
}

export function defaultRunShellSkipCondition(args: {
  cwd: string
  command: string
  localMemberPaths: readonly string[]
  timeoutMs: number
}): Promise<number | null> {
  const { promise, resolve: finish } = Promise.withResolvers<number | null>()
  let settled = false
  const child = spawn(args.command, {
    cwd: args.cwd,
    shell: true,
    detached: true,
    env: {
      ...process.env,
      QUIRKY_PIPELINE_MEMBERS: args.localMemberPaths.join('\n')
    }
  })
  const timer = setTimeout(() => {
    if (settled) {
      return
    }
    settled = true
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    finish(null)
  }, args.timeoutMs)

  child.on('error', () => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    finish(null)
  })
  child.on('close', (code) => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    finish(typeof code === 'number' ? code : null)
  })
  return promise
}

export type SkipCheckPorts = {
  resolveLocalWorkspace: (
    workspaceKey: string
  ) => Promise<ResolvedLocalWorkspace | null> | ResolvedLocalWorkspace | null
  readGitDiffNumstat: (directory: string, base: string) => Promise<number | null>
  readGitChangedFiles: (directory: string, base: string) => Promise<string[] | null>
  runShellSkipCondition: (args: {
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
}

export async function evaluateStageSkipConditions(
  workstream: Workstream,
  stage: PipelineStage,
  ports: SkipCheckPorts
): Promise<{ met: boolean; reason: string } | null> {
  if (stage.required || stage.skipConditions.length === 0) {
    return null
  }

  let hasAnyFolder = false
  let hasAnyGit = false
  const localGitPaths: string[] = []
  const localMemberPaths: string[] = []
  const remoteGitMembers: Member[] = []

  for (const member of workstream.members) {
    if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
      const resolved = await ports.resolveLocalWorkspace(member.workspaceKey)
      if (!resolved) {
        continue
      }
      localMemberPaths.push(resolved.path)
      if (resolved.kind === 'folder') {
        hasAnyFolder = true
      } else {
        hasAnyGit = true
        localGitPaths.push(resolved.path)
      }
    } else if (member.workspaceKey.startsWith('folder:')) {
      hasAnyFolder = true
    } else {
      hasAnyGit = true
      remoteGitMembers.push(member)
    }
  }

  const hasFolderOnly = hasAnyFolder && !hasAnyGit
  let diffLinesCache: number | null | undefined
  let changedFilesCache: string[] | null | undefined

  const getDiffLines = async (): Promise<number | null> => {
    if (diffLinesCache !== undefined) {
      return diffLinesCache
    }
    if (hasFolderOnly || !hasAnyGit) {
      diffLinesCache = null
      return null
    }
    let total = 0
    for (const path of localGitPaths) {
      const count = await ports.readGitDiffNumstat(path, workstream.branchBase)
      if (count === null) {
        diffLinesCache = null
        return null
      }
      total += count
    }
    for (const member of remoteGitMembers) {
      if (!ports.readPeerMemberState) {
        diffLinesCache = null
        return null
      }
      const state = await ports
        .readPeerMemberState(member.hostId, member.workspaceKey, workstream.branchBase)
        .catch(() => null)
      if (!state || state.diffLines === null) {
        diffLinesCache = null
        return null
      }
      total += state.diffLines
    }
    diffLinesCache = total
    return total
  }

  const getChangedFiles = async (): Promise<string[] | null> => {
    if (changedFilesCache !== undefined) {
      return changedFilesCache
    }
    if (hasFolderOnly || !hasAnyGit || remoteGitMembers.length > 0) {
      changedFilesCache = null
      return null
    }
    const files: string[] = []
    for (const path of localGitPaths) {
      const memberFiles = await ports.readGitChangedFiles(path, workstream.branchBase)
      if (memberFiles === null) {
        changedFilesCache = null
        return null
      }
      files.push(...memberFiles)
    }
    changedFilesCache = files
    return files
  }

  for (const condition of stage.skipConditions) {
    const facts: SkipConditionFacts = {
      diffLines: condition.kind === 'diff-lines-lt' ? await getDiffLines() : null,
      changedFiles: condition.kind === 'changed-files-match' ? await getChangedFiles() : null,
      hasFolderOnly,
      hasAnyFolder,
      shellExitCode:
        condition.kind === 'shell'
          ? await ports.runShellSkipCondition({
              cwd: workstream.home.folderPath,
              command: condition.command,
              localMemberPaths,
              timeoutMs: SKIP_SHELL_TIMEOUT_MS
            })
          : undefined
    }
    const result = evaluateSkipConditionResult(condition, facts)
    if (result.met) {
      return result
    }
  }

  return null
}

export function resolveOutputAbsolutePath(
  workstream: Workstream,
  outputPath: string,
  singleMemberPath: string | null
): string {
  if (isAbsolute(outputPath)) {
    return outputPath
  }
  const baseDir = singleMemberPath ?? workstream.home.folderPath
  return resolve(baseDir, outputPath)
}

export function buildStageDecisionQuestion(args: {
  kind: StageDecisionKind
  stage: PipelineStage
  state: StageRunState
  effectiveAttemptsCount?: number
  effectiveRoundsCount?: number
  effectiveRelaunchesCount?: number
  reason?: string
  skill?: string | null
  sessionId?: string | null
  role?: StageSessionRole
  memberKeys?: readonly string[]
  relayedSummaries?: readonly string[]
  degradedFrom?: readonly string[]
  mergedHandoff?: boolean
  question?: string
}): string {
  const { stage, state } = args
  switch (args.kind) {
    case 'stage-approval': {
      if (args.degradedFrom?.includes('remote-check')) {
        const detail =
          args.relayedSummaries && args.relayedSummaries.length > 0
            ? ` Relayed review: ${args.relayedSummaries.join(' | ')}`
            : ''
        return args.mergedHandoff
          ? `Approve ${stage.name} and its handoff (remote check)?${detail}`
          : `Approve ${stage.name} (remote check)?${detail}`
      }
      if (args.degradedFrom && args.degradedFrom.length > 0) {
        const names = args.memberKeys && args.memberKeys.length > 0 ? args.memberKeys.join(', ') : 'members'
        return args.mergedHandoff
          ? `Mark ${stage.name} and its handoff done for ${names}?`
          : `Mark ${stage.name} done for ${names}?`
      }
      return args.mergedHandoff
        ? `Approve ${stage.name} and its handoff?`
        : `Approve ${stage.name}?`
    }
    case 'handoff-approval':
      return `Approve handoff for ${stage.name}?`
    case 'round-cap':
      return `${stage.name} hit ${args.effectiveRoundsCount ?? state.round} rounds: allow more rounds, accept, or stop?`
    case 'attempts-exhausted':
      return `${stage.name} could not pass its gate in ${args.effectiveAttemptsCount ?? state.attempts} attempts: keep trying, skip, or stop?`
    case 'check-errors':
      return `${stage.name} hit ${state.consecutiveCheckErrors} check errors in a row: retry, skip, or stop?`
    case 'relaunches-exhausted':
      return `${stage.name} used all ${args.effectiveRelaunchesCount ?? state.relaunches} relaunches: allow more, skip, or stop?`
    case 'stage-skip':
      return `Skip ${stage.name}? Reason: ${args.reason ?? 'requested by orchestrator'}`
    case 'cast-fallback':
      return `No agent fits ${stage.name} (${args.role ?? 'work'}). Choose an allowed agent, relax the rule, or stop.`
    case 'missing-skill':
      return `Skill "${args.skill ?? stage.skill ?? ''}" is missing or unshared for ${stage.name}. Retry, run prompt-only, or stop?`
    case 'stuck-hard-limit':
      return `Session ${args.sessionId ?? ''} in ${stage.name} reached the ${stage.limits.hardMinutes}m hard limit: continue, relaunch fresh, skip, or stop?`
    case 'unanswered-question':
      return `${args.sessionId ?? 'Worker'} asks: ${args.question ?? 'waiting for an answer'}`
  }
}
