import { rm, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { optionsForStageDecision } from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import {
  effectiveAttempts,
  effectiveRelaunches,
  effectiveRoundCap,
  findingsSignature,
  isOneShotReviewer
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  MemberGateCheckResult,
  PipelineStage,
  StageDecisionKind,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { gitExecFileAsync } from '../git/runner'
import type { ResolvedLocalWorkspace } from './pipeline-gate-runner'
import { unapprovedReviewerFailure } from './pipeline-review-revision'
import {
  buildStageDecisionQuestion,
  findStageAndState,
  hasBindingRecordedRoundResult,
  isLocalHostId
} from './pipeline-stage-helpers'
import type { WorkstreamPipelineDecisionParams } from './workstream-decisions'

export type ReconcilePorts = {
  workstreams: {
    get(id: string): { workstream: Workstream }
    mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream>
    activeIds(): Promise<string[]>
  }
  resolveLocalWorkspace: (
    workspaceKey: string
  ) => Promise<ResolvedLocalWorkspace | null> | ResolvedLocalWorkspace | null
  stopSession: (sessionId: string) => Promise<void>
  filePipelineDecision: (
    workstreamId: string,
    params: WorkstreamPipelineDecisionParams
  ) => Promise<unknown>
  advanceAfterStage: (workstreamId: string, stageId: string) => Promise<void>
  gitRestoreOverlay?: (directory: string, relPath: string) => Promise<void>
  gitRemoveTempWorktree?: (directory: string, tempWorktreePath: string) => Promise<void>
  gitWorktreePrune?: (directory: string) => Promise<void>
  onSessionStopped?: (workstreamId: string, sessionId: string) => void
  now: () => number
}

function resolveMemberRelativePath(
  memberPath: string,
  filePath: string
): {
  absPath: string
  gitRelPath: string
} | null {
  if (!filePath || isAbsolute(filePath)) {
    return null
  }
  const root = resolve(memberPath)
  const absPath = resolve(root, filePath)
  const rel = relative(root, absPath)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null
  }
  return { absPath, gitRelPath: rel.split(sep).join('/') }
}

async function defaultRestoreOverlay(directory: string, relPath: string): Promise<void> {
  const resolved = resolveMemberRelativePath(directory, relPath)
  if (!resolved) {
    throw new Error(`Invalid overlay path: ${relPath}`)
  }
  await stat(directory)
  const insideWorkTree = await gitExecFileAsync(['rev-parse', '--is-inside-work-tree'], {
    cwd: directory
  })
  if (insideWorkTree.stdout.trim() !== 'true') {
    throw new Error(`Not inside a git work tree: ${directory}`)
  }
  const inHead = await gitExecFileAsync(['cat-file', '-e', `HEAD:${resolved.gitRelPath}`], {
    cwd: directory
  })
    .then(() => true)
    .catch(() => false)
  await (inHead
    ? gitExecFileAsync(['checkout', 'HEAD', '--', resolved.gitRelPath], { cwd: directory })
    : rm(resolved.absPath, { force: true }))
}

async function defaultRemoveTempWorktree(
  directory: string,
  tempWorktreePath: string
): Promise<void> {
  try {
    await gitExecFileAsync(['worktree', 'remove', '--force', tempWorktreePath], {
      cwd: directory
    })
  } catch {
    await rm(tempWorktreePath, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function defaultPruneWorktrees(directory: string): Promise<void> {
  await gitExecFileAsync(['worktree', 'prune'], { cwd: directory }).catch(() => undefined)
}

type StageCleanupFailures = {
  overlayFailed: boolean
  failedTempWorktrees: { memberKey: string; path: string }[]
}

async function cleanupGateGitArtifacts(
  workstream: Workstream,
  ports: ReconcilePorts
): Promise<Map<string, StageCleanupFailures>> {
  const failuresByStage = new Map<string, StageCleanupFailures>()
  const run = workstream.pipelineRun
  if (!run) {
    return failuresByStage
  }
  const restoreOverlay = ports.gitRestoreOverlay ?? defaultRestoreOverlay
  const removeTemp = ports.gitRemoveTempWorktree ?? defaultRemoveTempWorktree
  const prune = ports.gitWorktreePrune ?? defaultPruneWorktrees

  for (const stageState of Object.values(run.stages)) {
    const gateRun = stageState.gateRun
    if (!gateRun) {
      continue
    }

    let overlayFailed = false
    if (gateRun.overlay) {
      const member = workstream.members.find((m) => m.workspaceKey === gateRun.overlay?.memberKey)
      if (!member || isLocalHostId(member.hostId, workstream.ownerHostId)) {
        const resolved = await ports.resolveLocalWorkspace(gateRun.overlay.memberKey)
        if (!resolved) {
          overlayFailed = true
          console.warn(
            '[pipelines] local workspace unavailable for gate overlay restore on startup',
            gateRun.overlay.memberKey
          )
        } else if (resolved.kind !== 'git') {
          overlayFailed = true
          console.warn(
            '[pipelines] expected git workspace for gate overlay restore on startup',
            gateRun.overlay.memberKey
          )
        } else {
          try {
            await restoreOverlay(resolved.path, gateRun.overlay.path)
          } catch (error) {
            overlayFailed = true
            console.warn('[pipelines] failed to restore gate overlay on startup', error)
          }
        }
      }
    }

    const failedTempWorktrees: { memberKey: string; path: string }[] = []
    const prunedDirs = new Set<string>()
    for (const temp of gateRun.tempWorktrees) {
      const member = workstream.members.find((m) => m.workspaceKey === temp.memberKey)
      if (member && !isLocalHostId(member.hostId, workstream.ownerHostId)) {
        continue
      }
      const resolved = await ports.resolveLocalWorkspace(temp.memberKey)
      if (resolved && resolved.kind === 'git') {
        try {
          await removeTemp(resolved.path, temp.path)
        } catch (error) {
          failedTempWorktrees.push(temp)
          console.warn('[pipelines] failed to remove temp worktree on startup', error)
        }
        prunedDirs.add(resolved.path)
      }
    }
    for (const dir of prunedDirs) {
      await prune(dir)
    }

    if (overlayFailed || failedTempWorktrees.length > 0) {
      failuresByStage.set(stageState.stageId, { overlayFailed, failedTempWorktrees })
    }
  }
  return failuresByStage
}

function hasCapRoundFail(stage: PipelineStage, state: StageRunState): boolean {
  if (!stage.rounds) {
    return false
  }
  const cap = effectiveRoundCap(stage, state)
  if (state.verdicts.some((verdict) => verdict.status === 'fail' && verdict.round >= cap)) {
    return true
  }
  if (!stage.rounds.stopOnNoProgress) {
    return false
  }
  for (const verdict of state.verdicts) {
    if (verdict.status !== 'fail' || verdict.round <= 1) {
      continue
    }
    const prevRound = state.rounds.find((record) => record.round === verdict.round - 1)
    if (
      prevRound?.findingsSignature &&
      prevRound.findingsSignature === findingsSignature(verdict.findingKeys)
    ) {
      return true
    }
  }
  return false
}

function hasExhaustedRelaunch(stage: PipelineStage, state: StageRunState): boolean {
  const cap = effectiveRelaunches(stage, state)
  if (state.relaunches < cap) {
    return false
  }
  return state.sessions.some(
    (binding) => binding.endedAt !== null && !hasBindingRecordedRoundResult(state, binding)
  )
}

function interruptedGateResult(workstream: Workstream): MemberGateCheckResult[] {
  if (workstream.members.length === 0) {
    return [
      {
        memberKey: workstream.home.workspaceKey,
        hostId: workstream.ownerHostId,
        status: 'check-error',
        reason: 'interrupted-by-restart',
        summary: 'Gate check was interrupted by host restart.',
        outputTail: null
      }
    ]
  }
  return workstream.members.map((member) => ({
    memberKey: member.workspaceKey,
    hostId: member.hostId,
    status: 'check-error',
    reason: 'interrupted-by-restart',
    summary: 'Gate check was interrupted by host restart.',
    outputTail: null
  }))
}

export async function reconcilePipelinesOnStart(ports: ReconcilePorts): Promise<void> {
  const activeIds = await ports.workstreams.activeIds()
  for (const workstreamId of activeIds) {
    const { workstream } = ports.workstreams.get(workstreamId)
    const run = workstream.pipelineRun
    if (!run) {
      continue
    }

    const cleanupFailures =
      run.status === 'running'
        ? await cleanupGateGitArtifacts(workstream, ports)
        : new Map<string, StageCleanupFailures>()

    const sessionsToStop: string[] = []
    const at = new Date(ports.now()).toISOString()

    const updated = await ports.workstreams.mutate(workstreamId, (draft) => {
      const currentRun = draft.pipelineRun
      if (!currentRun) {
        return
      }
      let mutated = false

      for (const stage of currentRun.definition.stages) {
        const state = currentRun.stages[stage.id]
        if (!state) {
          continue
        }

        if (
          currentRun.status === 'running' &&
          (state.status === 'checking-gate' || state.gateRun !== null)
        ) {
          const wasCheckingGate = state.status === 'checking-gate'
          const prior = state.gateRun?.priorStatus
          state.status =
            prior && prior !== 'checking-gate' ? prior : stage.rounds ? 'in-round' : 'open'
          const failures = cleanupFailures.get(stage.id)
          state.gateRun =
            failures && state.gateRun
              ? {
                  ...state.gateRun,
                  tempWorktrees: failures.failedTempWorktrees,
                  overlay: failures.overlayFailed ? state.gateRun.overlay : null
                }
              : null
          if (wasCheckingGate) {
            state.gateResults = interruptedGateResult(draft)
            state.consecutiveCheckErrors += 1
            draft.activity.push({
              at,
              kind: 'stage-gate-failed',
              summary: `${stage.name} gate check interrupted by restart`,
              subject: stage.id
            })
          }
          mutated = true
        }
        const isCurrentStage =
          currentRun.status === 'running' && currentRun.currentStageId === stage.id
        if (
          isCurrentStage &&
          (state.status === 'open' || state.status === 'in-round') &&
          isOneShotReviewer(stage) &&
          unapprovedReviewerFailure(draft, currentRun.id, state)
        ) {
          state.status = 'waiting-on-you'
          mutated = true
        }
        if (!isCurrentStage) {
          for (const binding of state.sessions) {
            if (binding.endedAt === null) {
              binding.endedAt = at
              sessionsToStop.push(binding.sessionId)
              mutated = true
            }
          }
        }
      }

      if (mutated) {
        currentRun.updatedAt = at
      }
    })

    for (const sessionId of sessionsToStop) {
      await ports.stopSession(sessionId).catch((error) => {
        console.warn('[pipelines] failed to stop stale stage session on startup', sessionId, error)
      })
      ports.onSessionStopped?.(workstreamId, sessionId)
    }

    const updatedRun = updated.pipelineRun
    if (!updatedRun || updatedRun.status !== 'running' || !updatedRun.currentStageId) {
      continue
    }

    const current = findStageAndState(updatedRun, updatedRun.currentStageId)
    if (!current) {
      continue
    }
    const { stage, state } = current

    if (state.status === 'passed' || state.status === 'skipped') {
      await ports.advanceAfterStage(workstreamId, stage.id)
      continue
    }

    const refilings: { kind: StageDecisionKind; round: number | null }[] = []
    if (state.attempts >= effectiveAttempts(stage, state)) {
      refilings.push({ kind: 'attempts-exhausted', round: stage.rounds ? state.round : null })
    }
    const reviewFailure = isOneShotReviewer(stage)
      ? unapprovedReviewerFailure(updated, updatedRun.id, state)
      : undefined
    if (reviewFailure) {
      refilings.push({ kind: 'round-cap', round: reviewFailure.round })
    }
    if (hasCapRoundFail(stage, state)) {
      refilings.push({ kind: 'round-cap', round: state.round })
    }
    if (state.consecutiveCheckErrors >= 3) {
      refilings.push({ kind: 'check-errors', round: stage.rounds ? state.round : null })
    }
    if (hasExhaustedRelaunch(stage, state)) {
      refilings.push({ kind: 'relaunches-exhausted', round: stage.rounds ? state.round : null })
    }

    for (const item of refilings) {
      const singleRevision = item.kind === 'round-cap' && reviewFailure !== undefined
      const question = buildStageDecisionQuestion({
        kind: item.kind,
        stage,
        state,
        effectiveAttemptsCount: effectiveAttempts(stage, state),
        effectiveRoundsCount: effectiveRoundCap(stage, state),
        effectiveRelaunchesCount: effectiveRelaunches(stage, state)
      })
      await ports.filePipelineDecision(workstreamId, {
        question,
        options: optionsForStageDecision(item.kind, { singleRevision }),
        ...(singleRevision ? { floor: 'required-stage' } : {}),
        stage: {
          kind: item.kind,
          pipelineRunId: updatedRun.id,
          stageId: stage.id,
          round: item.round,
          sessionId: null,
          skill: null,
          degradedFrom: [],
          memberKeys: singleRevision
            ? [reviewFailure.memberKey]
            : updated.members.map((member) => member.workspaceKey)
        }
      })
    }
  }
}
