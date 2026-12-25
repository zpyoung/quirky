import { FakeWorkstreamsProvider } from '../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import { scopeMemberSchema } from '../../plugins/pipelines/src/contracts/workstreams-scope-v1'
import { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import { createFakeScopePort } from '../../plugins/pipelines/src/engine/scope-port'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import type { RepositoryQuery } from '../../src/shared/plugins/repository-reviews'

export const project = 'project:p1'
export const head = 'a'.repeat(40)
export type WorkspaceState = Awaited<ReturnType<GateExecutionPorts['readWorkspaceState']>>

export const cleanState = (headOid: string | null = head): WorkspaceState => ({
  state: 'git',
  headOid,
  dirty: false,
  dirtyPaths: [],
  branch: 'feat/test',
  activeSessions: 0
})

/** The commit a pull request lookup asks about; branch and ancestry lookups name none. */
export const queriedHead = (query: RepositoryQuery) =>
  query.kind === 'review' ? query.headCommit : null

export const ran = (exitCode: number | null, stderr = '') => ({
  status: 'completed' as const,
  exitCode,
  timedOut: false,
  stdout: '',
  stderr,
  headBefore: head,
  headAfter: head,
  sourceChanged: false,
  durationMs: 1
})

type SeededMember = [key: string, kind: 'git' | 'folder', hostId?: string]

function member(memberKey: string, kind: 'git' | 'folder', hostId = 'local') {
  return scopeMemberSchema.parse({
    memberKey,
    workspaceId: `${kind === 'git' ? 'worktree' : 'folder'}:${memberKey}`,
    hostId,
    repoId: kind === 'git' ? memberKey : null,
    label: memberKey,
    kind,
    ownership: 'owned',
    remote: hostId !== 'local'
  })
}

export function setupGateRun(
  gates: Partial<GateExecutionPorts> = {},
  members: SeededMember[] = [['service', 'git']]
) {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const library = new DefinitionLibrary(db, { persistFiles: false })
  const runs = new PipelineRunStore(db)
  const ws = new FakeWorkstreamsProvider()
  const scope = createFakeScopePort(ws)
  ws.seedScope({
    scopeId: 'ws_1',
    projectKey: project,
    members: members.map((seeded) => member(...seeded))
  })
  const engine = new PipelineEngine({
    runs,
    library,
    scope,
    gates: {
      readWorkspaceState: async () => cleanState(),
      runSnapshot: async () => ran(0),
      ...gates
    }
  })
  const apply = async (pipelineId: string, startStageId: string) =>
    (
      await engine.apply(project, {
        scopeId: 'ws_1',
        pipelineId,
        startStageId,
        operationId: `apply-${pipelineId}-${startStageId}`
      })
    ).runId
  const read = (runId: string) => runs.getRun(project, runId)!
  /** Answers the stage's open card and lets the run consume the answer. */
  const answer = async (
    runId: string,
    stageId: string,
    optionId: string,
    settledBy: 'owner' | 'liaison' = 'owner'
  ) => {
    const card = read(runId).stages[stageId]!.decisions.find((d) => d.state === 'pending')!
    ws.settleDecision({
      scopeId: 'ws_1',
      decisionId: card.decisionId,
      optionId,
      text: null,
      settledBy
    })
    const changes = await scope.changes(project, { scopeId: 'ws_1' })
    await engine.handleScopeEvent(project, changes.events.at(-1)!)
  }
  return { db, library, runs, ws, scope, engine, apply, read, answer }
}
