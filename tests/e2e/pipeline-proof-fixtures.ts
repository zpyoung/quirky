import { expect, vi } from 'vitest'
import type { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { withStageCompletions } from '../../plugins/pipelines/src/history/stage-completion'
import { cleanState, project, ran, setupGateRun, queriedHead } from './pipeline-gate-fixtures'

export const A = 'a'.repeat(40)
export const B = 'b'.repeat(40)
export const declaredTest = {
  memberKey: 'service',
  command: 'pnpm test week-goal',
  testFilePath: 'src/week-goal.test.ts',
  contents: 'expect(goal).toBeNull()'
}

export type Members = NonNullable<Parameters<typeof setupGateRun>[1]>
export const WORKTREE: Members = [['service', 'git']]
export const REMOTE: Members = [['service', 'git', 'ssh:build-box']]

/** A run over workspaces whose commit and cleanliness a test moves between calls. */
export function setup(members: Members = WORKTREE, gates: Partial<GateExecutionPorts> = {}) {
  const heads: Record<string, string> = {}
  const dirty = new Set<string>()
  const keyOf = (workspaceId: string) => workspaceId.split(':')[1]!
  const headOf = (workspaceId: string) => heads[keyOf(workspaceId)] ?? A
  const runSnapshot = vi.fn<GateExecutionPorts['runSnapshot']>(async (request) => {
    const failing = !!request.baseRef || request.operationId.includes('_reproduce_')
    const at = headOf(request.workspaceId)
    return { ...ran(failing ? 1 : 0), headBefore: at, headAfter: at }
  })
  const f = setupGateRun(
    {
      runSnapshot,
      readWorkspaceState: async (query) => ({
        ...cleanState(headOf(query.workspaceId)),
        ...(dirty.has(keyOf(query.workspaceId)) ? { dirty: true, dirtyPaths: ['x'] } : {})
      }),
      inspectRepository: async (query) => ({
        state: 'draft',
        identity: { provider: 'github', repo: 'o/r', number: 1 },
        headSha: queriedHead(query)
      }),
      ...gates
    },
    members
  )
  const startWorker = vi.spyOn(f.scope, 'startWorker')
  const asked = vi.spyOn(f.scope, 'requestDecision')
  const moveTo = (oid: string, key = 'service') => {
    heads[key] = oid
  }
  const advance = (runId: string, stageId: string, engine: PipelineEngine = f.engine) =>
    engine.advanceStage(project, {
      runId,
      stageId,
      declaredTest: stageId === 'reproduce' ? declaredTest : undefined
    })
  const review = (runId: string, stageId = 'review', reviewedCommit?: string) =>
    f.engine.recordReviewerVerdict(project, {
      runId,
      stageId,
      bySessionId: 'tool:reviewer',
      status: 'pass',
      summary: 'Looks right.',
      reviewedCommit
    })
  const cards = (runId: string) =>
    Object.values(f.read(runId).stages).flatMap((stage) => stage.decisions)
  const lastBody = () => asked.mock.calls.at(-1)![1].body
  const completion = (runId: string, stageId: string) =>
    withStageCompletions(f.runs.history.getRunDetail(project, runId), f.read(runId))!.stages.find(
      (stage) => stage.stageId === stageId
    )?.completion
  /** Bug fix with its reproduction, fix and simplify accepted on commit A. */
  const fixedOnA = async () => {
    const runId = await f.apply('bug-fix', 'reproduce')
    await advance(runId, 'reproduce')
    expect((await advance(runId, 'fix')).outcome).toBe('passed')
    expect((await advance(runId, 'simplify')).outcome).toBe('passed')
    return runId
  }
  return {
    ...f,
    dirty,
    runSnapshot,
    startWorker,
    asked,
    moveTo,
    advance,
    review,
    cards,
    lastBody,
    completion,
    fixedOnA
  }
}
