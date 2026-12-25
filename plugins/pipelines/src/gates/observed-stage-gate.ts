import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type {
  MemberGateCheckResult,
  PipelineRunRecord,
  StageOutputSnapshot,
  StageRunState
} from '../engine/run-state'
import {
  evaluateStageGate,
  type GateEvaluationSummary,
  type GateExecutionPorts
} from './gate-evaluator'
import { scopeGateExecution } from './scoped-gate-execution'

type Observed = ReadonlyMap<string, ExecutionSnapshotStateResult>

/** Reads every Git member once; a failed read is an unavailable state, never an error. */
export async function observeMembers(
  run: PipelineRunRecord,
  members: readonly ScopeMember[],
  ports: GateExecutionPorts,
  known: Observed = new Map()
): Promise<Observed> {
  const { readWorkspaceState } = scopeGateExecution(run, ports)
  const states = await Promise.all(
    members.map(async (member): Promise<[string, ExecutionSnapshotStateResult]> => {
      const state =
        member.kind === 'git'
          ? (known.get(member.memberKey) ??
            (await readWorkspaceState({
              projectKey: run.projectKey,
              workspaceId: member.workspaceId,
              hostId: member.hostId
            })))
          : { state: 'folder' as const, activeSessions: 0 }
      // File names aren't needed to bind a result, so they are not saved with it.
      return [member.memberKey, state.state === 'git' ? { ...state, dirtyPaths: [] } : state]
    })
  )
  return new Map(states)
}

function timeSnapshotRuns(ports: GateExecutionPorts) {
  const spent = new Map<string, { elapsedMs: number; runnerMs: number }>()
  const place = (workspaceId: string, hostId: string | undefined) =>
    JSON.stringify([workspaceId, hostId ?? 'local'])
  return {
    ports: {
      ...ports,
      async runSnapshot(request) {
        // The wall clock can be set back while a command runs.
        const startedAt = performance.now()
        const result = await ports.runSnapshot(request)
        if (result.status === 'completed') {
          const key = place(request.workspaceId, request.hostId)
          const before = spent.get(key) ?? { elapsedMs: 0, runnerMs: 0 }
          spent.set(key, {
            elapsedMs: before.elapsedMs + Math.round(performance.now() - startedAt),
            runnerMs: before.runnerMs + result.durationMs
          })
        }
        return result
      }
    } satisfies GateExecutionPorts,
    of: (member: ScopeMember) => spent.get(place(member.workspaceId, member.hostId))
  }
}

const NAMES_THE_HEAD: Record<string, true> = {
  check_verified: true,
  check_failed: true,
  test_passed_unexpectedly: true,
  reviewer_passed: true,
  reviewer_pass_relayed: true,
  reviewer_independence_unavailable: true,
  reviewed_on_dirty_tree: true,
  reviewed_commit_unknown: true,
  dirty_unknown: true,
  no_changes: true,
  workspace_dirty: true,
  head_changed_since_review: true,
  unverifiable_head: true
}

/** The commit a result proves the member held; other results name a base or a reviewed commit. */
function commitFromResults(
  results: readonly MemberGateCheckResult[],
  memberKey: string
): string | null {
  return (
    results.find(
      (result) => result.memberKey === memberKey && Object.hasOwn(NAMES_THE_HEAD, result.reason)
    )?.inputFingerprint ?? null
  )
}

/**
 * Evaluates the gate as before, then notes what each member held when the stage was handed over.
 * With `observe` off it asks the host for nothing more than the gate itself does.
 */
export async function evaluateObservedStageGate(
  run: PipelineRunRecord,
  stage: PipelineStage,
  stageState: StageRunState,
  members: readonly ScopeMember[],
  ports: GateExecutionPorts,
  observe: boolean,
  /** The gate's own ports, for a caller that tells its reads from the ones noted here. */
  gatePorts: GateExecutionPorts = ports,
  provenBases?: ReadonlySet<string>
): Promise<{
  evaluation: GateEvaluationSummary
  outputs: StageOutputSnapshot[]
  noted: ReadonlyMap<string, ExecutionSnapshotStateResult>[]
}> {
  const timed = timeSnapshotRuns(gatePorts)
  const before = observe ? await observeMembers(run, members, ports) : null
  const evaluation = await evaluateStageGate(
    run,
    stage,
    stageState,
    members,
    timed.ports,
    provenBases
  )
  const after = observe ? await observeMembers(run, members, ports) : null
  const at = ports.nowIso?.() ?? new Date().toISOString()

  const results = evaluation.results.map((result) => {
    const member = members.find(({ memberKey }) => memberKey === result.memberKey)
    const seenBefore = before?.get(result.memberKey)
    const seenAfter = after?.get(result.memberKey)
    return {
      ...result,
      ...(member ? timed.of(member) : {}),
      ...(seenBefore && seenAfter ? { observed: { before: seenBefore, after: seenAfter } } : {})
    }
  })
  const outputs = members.map((member): StageOutputSnapshot => {
    const seen = before?.get(member.memberKey)
    return {
      memberKey: member.memberKey,
      hostId: member.hostId,
      workspaceId: member.workspaceId,
      attempt: stageState.attempts + 1,
      round: stageState.round,
      head: seen?.state === 'git' ? seen.headOid : commitFromResults(results, member.memberKey),
      changes: seen?.state === 'git' ? (seen.dirty ? 'uncommitted' : 'clean') : null,
      at
    }
  })
  return {
    evaluation: { ...evaluation, results },
    outputs,
    noted: before && after ? [before, after] : []
  }
}
