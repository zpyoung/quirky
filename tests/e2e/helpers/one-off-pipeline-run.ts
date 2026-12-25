import { HANDOFF_SCENARIO } from '@quirky/plugin-sdk/handoff-fixtures'
import type { RefereeProvider } from '@quirky/plugin-sdk/referee'
import type { z } from 'zod'
import { FakeWorkstreamsProvider } from '../../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import type { AttemptRecord } from '../../../plugins/pipelines/src/contracts/replay-records-v2'
import type { ScopeStartWorkerRequest } from '../../../plugins/pipelines/src/contracts/workstreams-scope-v1'
import { pipelineDefinitionSchema } from '../../../plugins/pipelines/src/domain/pipeline-schema'
import { PipelineEngine } from '../../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../../plugins/pipelines/src/engine/run-store'
import { createFakeScopePort } from '../../../plugins/pipelines/src/engine/scope-port'
import type { StageHandoffSources } from '../../../plugins/pipelines/src/engine/stage-handoff'
import { RunRecoveryGuard } from '../../../plugins/pipelines/src/engine/run-recovery-guard'
import { resumeWaitingStages } from '../../../plugins/pipelines/src/engine/waiting-stage-resume'
import type { GateExecutionPorts } from '../../../plugins/pipelines/src/gates/gate-evaluator'
import { DefinitionLibrary } from '../../../plugins/pipelines/src/library/definition-library'
import { OneOffCoordinator } from '../../../plugins/pipelines/src/one-off/one-off-coordinator'
import { admitStageReport } from '../../../plugins/pipelines/src/one-off/one-off-launch-state'
import type { ReportedFinding } from '../../../plugins/pipelines/src/replay/reported-findings'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import { syncScopeEvents } from '../../../plugins/pipelines/src/worker-scope-events'

export const projectKey = 'project:parser'
const databases: PipelinesDb[] = []

export function closeOneOffPipelineRuns(): void {
  for (const db of databases.splice(0)) {
    db.close()
  }
}

export type Stage = z.input<typeof pipelineDefinitionSchema>['stages'][number]
export const shellGate = {
  kind: 'evidence',
  check: 'shell',
  command: 'pnpm test',
  attempts: 1
} satisfies Stage['gate']

/** A one-off run over the real engine; only the workstream and the host's checks are stand-ins. */
export class OneOffPipelineRun {
  readonly db = new PipelinesDb(':memory:', { inMemory: true })
  readonly runs = new PipelineRunStore(this.db)
  readonly workstreams = new FakeWorkstreamsProvider({ nowMs: () => this.nowMs })
  readonly starts: ScopeStartWorkerRequest[] = []
  readonly sources: StageHandoffSources = {}
  readonly guard = new RunRecoveryGuard()
  readonly engine: PipelineEngine
  readonly library = new DefinitionLibrary(this.db, { persistFiles: false })
  readonly scope = createFakeScopePort(this.workstreams)
  private readonly oneOff: OneOffCoordinator
  nowMs = 1_700_000_000_000
  commit = 1
  uncommitted: string[] = []
  output = ''
  checkTimesOut = false
  beforeCheck: () => void | Promise<void> = () => undefined
  runId = ''

  constructor(refereeProvider?: RefereeProvider) {
    databases.push(this.db)
    const { startWorker } = this.scope
    this.scope.startWorker = (project, request) => {
      this.starts.push(request)
      return startWorker(project, request)
    }
    const deps = {
      runs: this.runs,
      library: this.library,
      scope: this.scope,
      gates: this.gates,
      nowMs: () => this.nowMs
    }
    this.engine = new PipelineEngine({ ...deps, handoffs: this.sources, refereeProvider })
    this.oneOff = new OneOffCoordinator({ ...deps, engine: this.engine })
  }

  private get head(): string {
    return String(this.commit).padStart(40, 'a')
  }

  private readonly gates: GateExecutionPorts = {
    readWorkspaceState: async () => ({
      state: 'git',
      headOid: this.head,
      dirty: this.uncommitted.length > 0,
      dirtyPaths: this.uncommitted,
      branch: 'fix/parser',
      activeSessions: 1
    }),
    runSnapshot: async () => {
      await this.beforeCheck()
      return {
        status: 'completed',
        exitCode: this.output ? 1 : 0,
        timedOut: this.checkTimesOut,
        stdout: this.output,
        stderr: '',
        headBefore: this.head,
        headAfter: this.head,
        sourceChanged: false,
        durationMs: 1
      }
    }
  }

  async start(
    stage: Partial<Stage>,
    goal = HANDOFF_SCENARIO.goal,
    earlier: Stage[] = []
  ): Promise<void> {
    this.library.create(projectKey, { id: 'fix', name: 'Fix', starter: 'blank', actor: 'owner' })
    this.library.saveDefinition(projectKey, {
      definition: pipelineDefinitionSchema.parse({
        id: 'fix',
        name: 'Fix',
        stages: [
          ...earlier,
          { id: 'build', name: 'Build', prompt: 'Fix it.', gate: shellGate, ...stage }
        ]
      }),
      expectedRevision: 1,
      actor: 'owner'
    })
    const started = await this.oneOff.start(projectKey, {
      operationId: 'start-fix',
      workspaceId: 'worktree:parser',
      workspaceLabel: 'fix/parser',
      pipelineId: 'fix',
      goal,
      startedBy: 'user',
      launchContext: { acceptanceCriteria: HANDOFF_SCENARIO.constraint }
    })
    if (started.status !== 'started') {
      throw new Error(started.reason)
    }
    this.runId = started.run.runId
  }

  get run() {
    const run = this.runs.getRun(projectKey, this.runId)
    if (!run) {
      throw new Error('The run is gone')
    }
    return run
  }

  get stage() {
    const { stages, currentStageId } = this.run
    const stage = stages[currentStageId ?? 'build']
    if (!stage) {
      throw new Error('The stage is gone')
    }
    return stage
  }

  get pendingDecision() {
    return this.stage.decisions.find(({ state }) => state === 'pending')
  }

  get attempts(): AttemptRecord[] {
    return this.runs.replay.ledger
      .records(projectKey, this.runId)
      .filter((record) => record.record === 'attempt')
  }

  /** The background job: saved answers first, then whichever agent is due. */
  async tick(): Promise<void> {
    this.nowMs += 60_000
    const deadline = Date.now() + 60_000
    const deps = { runs: this.runs, engine: this.engine, scope: this.scope, guard: this.guard }
    await syncScopeEvents(projectKey, deps, deadline)
    await resumeWaitingStages(projectKey, deps, deadline)
  }

  /** An agent starts, but the plugin never hears of it. */
  async tickWithLostReply(): Promise<void> {
    this.workstreams.faults.failNextStartWorkerWithTimeout = true
    await this.tick()
  }

  /** What the tools check first. A report of a replaced agent goes on, for the engine to refuse. */
  async admit(startIndex: number): Promise<void> {
    await admitStageReport(this.runs, this.engine, projectKey, {
      runId: this.runId,
      stageId: this.stage.stageId,
      launch: this.starts[startIndex]?.operationId
    })
  }

  /** What an agent sends back, with the ID its own instructions gave it. */
  async handOver(startIndex: number, handoffNote?: string) {
    await this.admit(startIndex)
    return this.engine.advanceStage(projectKey, {
      runId: this.runId,
      stageId: this.stage.stageId,
      handoffNote,
      handoffId: this.handoffId(startIndex)
    })
  }

  reject(startIndex: number | null, summary: string, findingKeys?: readonly ReportedFinding[]) {
    return this.review(startIndex, 'fail', summary, findingKeys)
  }

  async review(
    startIndex: number | null,
    status: 'pass' | 'fail',
    summary = '',
    findingKeys?: readonly ReportedFinding[]
  ) {
    if (startIndex !== null) {
      await this.admit(startIndex)
    }
    return this.engine.recordReviewerVerdict(projectKey, {
      runId: this.runId,
      stageId: this.stage.stageId,
      bySessionId: 'tool:cli',
      status,
      summary,
      findingKeys,
      handoffId: startIndex === null ? undefined : this.handoffId(startIndex)
    })
  }

  handoffId(startIndex: number): string | undefined {
    return /"handoffId":"([^"]+)"/.exec(this.starts[startIndex]?.prompt ?? '')?.[1]
  }

  async answer(optionId: string | null, text: string | null = null): Promise<void> {
    const decisionId = this.pendingDecision?.decisionId
    if (!decisionId) {
      throw new Error('Nothing is waiting for the owner')
    }
    this.workstreams.settleDecision({
      scopeId: this.run.scopeId,
      decisionId,
      optionId,
      text,
      settledBy: 'owner'
    })
    await this.tick()
  }

  loseSession(summary = ''): void {
    this.workstreams.finishWorker({
      scopeId: this.run.scopeId,
      sessionId: this.stage.sessions.at(-1)?.sessionId ?? '',
      outcome: 'crashed',
      summary
    })
  }
}
