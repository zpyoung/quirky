import { assessHandoffOperation, type HandoffPolicy } from '@quirky/plugin-sdk/handoff'
import { HANDOFF_INTERRUPTED_WRITE, HANDOFF_SCENARIO } from '@quirky/plugin-sdk/handoff-fixtures'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { FakeWorkstreamsProvider } from '../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import type { AttemptRecord } from '../../plugins/pipelines/src/contracts/replay-records-v2'
import type { ScopeStartWorkerRequest } from '../../plugins/pipelines/src/contracts/workstreams-scope-v1'
import { pipelineDefinitionSchema } from '../../plugins/pipelines/src/domain/pipeline-schema'
import { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import { createFakeScopePort } from '../../plugins/pipelines/src/engine/scope-port'
import type { StageHandoffSources } from '../../plugins/pipelines/src/engine/stage-handoff'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { OneOffCoordinator } from '../../plugins/pipelines/src/one-off/one-off-coordinator'
import { startWaitingOneOffStageAgents } from '../../plugins/pipelines/src/one-off/one-off-stage-launch'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import { syncScopeEvents } from '../../plugins/pipelines/src/worker-scope-events'

const projectKey = 'project:parser'
const MARKER = /MARKER-[A-Z-]+/g
const databases: PipelinesDb[] = []

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

type Stage = z.input<typeof pipelineDefinitionSchema>['stages'][number]
const shellGate: Stage['gate'] = {
  kind: 'evidence',
  check: 'shell',
  command: 'pnpm test',
  attempts: 1
}

/** A one-off run over the real engine; only the workstream and the host's checks are stand-ins. */
class HandoffRun {
  readonly db = new PipelinesDb(':memory:', { inMemory: true })
  readonly runs = new PipelineRunStore(this.db)
  readonly workstreams = new FakeWorkstreamsProvider({ nowMs: () => this.nowMs })
  readonly starts: ScopeStartWorkerRequest[] = []
  readonly sources: StageHandoffSources = {}
  readonly engine: PipelineEngine
  private readonly library = new DefinitionLibrary(this.db, { persistFiles: false })
  private readonly scope = createFakeScopePort(this.workstreams)
  private readonly oneOff: OneOffCoordinator
  nowMs = 1_700_000_000_000
  commit = 1
  uncommitted: string[] = []
  output = ''
  runId = ''

  constructor() {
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
    this.engine = new PipelineEngine({ ...deps, handoffs: this.sources })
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
    runSnapshot: async () => ({
      status: 'completed',
      exitCode: this.output ? 1 : 0,
      timedOut: false,
      stdout: this.output,
      stderr: '',
      headBefore: this.head,
      headAfter: this.head,
      sourceChanged: false,
      durationMs: 1
    })
  }

  async start(stage: Partial<Stage>, goal = HANDOFF_SCENARIO.goal): Promise<void> {
    this.library.create(projectKey, { id: 'fix', name: 'Fix', starter: 'blank', actor: 'owner' })
    this.library.saveDefinition(projectKey, {
      definition: pipelineDefinitionSchema.parse({
        id: 'fix',
        name: 'Fix',
        stages: [{ id: 'build', name: 'Build', prompt: 'Fix it.', gate: shellGate, ...stage }]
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
    const stage = this.run.stages.build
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
    const deps = { runs: this.runs, engine: this.engine, scope: this.scope }
    await syncScopeEvents(projectKey, deps, deadline)
    await startWaitingOneOffStageAgents(projectKey, deps, deadline)
  }

  /** What an agent sends back, with the ID its own instructions gave it. */
  handOver(startIndex: number, handoffNote?: string) {
    return this.engine.advanceStage(projectKey, {
      runId: this.runId,
      stageId: 'build',
      handoffNote,
      handoffId: this.handoffId(startIndex)
    })
  }

  reject(startIndex: number | null, summary: string) {
    return this.engine.recordReviewerVerdict(projectKey, {
      runId: this.runId,
      stageId: 'build',
      bySessionId: 'tool:cli',
      status: 'fail',
      summary,
      handoffId: startIndex === null ? undefined : this.handoffId(startIndex)
    })
  }

  handoffId(startIndex: number): string | undefined {
    return /"handoffId":"([^"]+)"/.exec(this.starts[startIndex]?.prompt ?? '')?.[1]
  }

  async answer(optionId: string, text: string | null = null): Promise<void> {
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
    const session = this.stage.sessions.at(-1)
    this.workstreams.finishWorker({
      scopeId: this.run.scopeId,
      sessionId: session?.sessionId ?? '',
      outcome: 'crashed',
      summary
    })
  }
}

const markers = (text = '') => [...new Set(text.match(MARKER) ?? [])].sort()

describe('pipeline handoffs', () => {
  it.each(['handoff', 'evidence-only', 'clean'] as const)(
    'gives a %s replacement only what the shared scenario allows',
    async (policy) => {
      const f = new HandoffRun()
      f.sources.readResource = async (ref) =>
        HANDOFF_SCENARIO.resources.find((entry) => entry.ref.id === ref.id)?.found ?? null
      const resources = HANDOFF_SCENARIO.resources.map(({ ref }) => ref)
      await f.start({ handoff: { policy, resources } })
      f.uncommitted = [HANDOFF_SCENARIO.scratch]
      f.output = HANDOFF_SCENARIO.failure
      await f.engine.recordVerdict(projectKey, {
        runId: f.runId,
        stageId: 'build',
        memberKey: f.starts[0]?.memberKey ?? '',
        bySessionId: 'evaluator',
        status: 'pass',
        reviewedHeadOid: null,
        findingKeys: [{ id: 'hidden', expected: HANDOFF_SCENARIO.evaluator }]
      })
      await f.handOver(0, HANDOFF_SCENARIO.notes)
      f.loseSession(HANDOFF_SCENARIO.transcript)
      await f.answer('keep-trying', HANDOFF_SCENARIO.steering)

      expect(f.starts).toHaveLength(2)
      expect(markers(f.starts[1]?.prompt)).toEqual([...HANDOFF_SCENARIO.reaches[policy]].sort())
      expect(f.starts[1]?.prompt).toContain('uncommitted changes no check has read')
      const [first, second] = f.attempts
      expect(second).toMatchObject({
        parent: first?.key,
        resetReason: 'owner-answered',
        policy: { requested: policy, effective: policy },
        handoff: {
          input: `commit:${'1'.padStart(40, 'a')}`,
          isolation: { gaps: ['workspace_shared', 'memory_not_verified'] },
          allowance: { attempts: { limit: 2, spent: 1 }, costUsd: { limit: null, spent: null } }
        }
      })
      const withheld = second?.handoff?.audit.withheld ?? []
      expect(
        withheld.filter(({ id }) => id.startsWith('resource-')).map(({ reason }) => reason)
      ).toEqual(HANDOFF_SCENARIO.withheldResources)
      expect(JSON.stringify(second)).not.toMatch(MARKER)

      await f.handOver(1)
      await f.answer('keep-trying')
      expect(f.starts).toHaveLength(3)
      expect(markers(f.starts[2]?.prompt)).toContain('MARKER-GOAL')
      expect(markers(f.starts[2]?.prompt)).not.toContain('MARKER-STEERING')
    }
  )

  it('starts nothing new after a failed check when the stage has no handoff', async () => {
    const f = new HandoffRun()
    await f.start({ continueSession: true })
    f.output = 'one failure'
    await f.handOver(0)
    await f.answer('keep-trying', 'Try the parser')
    expect(f.starts).toHaveLength(1)
    expect(f.starts[0]?.prompt).not.toContain('handoffId')
    expect(f.run.handoffTask).toBeUndefined()
    expect(f.stage.decisions[0]).not.toHaveProperty('note')
    expect(f.attempts[0]?.policy).toEqual({
      requested: 'continue',
      effective: 'fresh',
      reason: 'continue_not_supported',
      revision: 1
    })
  })

  it('finishes an interrupted replacement once, and ignores what the old agent reports later', async () => {
    const f = new HandoffRun()
    await f.start({ handoff: { policy: 'evidence-only' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    f.workstreams.faults.failNextStartWorkerWithTimeout = true
    await f.tick()
    expect(f.stage.sessions).toHaveLength(1)

    f.output = ''
    expect((await f.handOver(0)).outcome).toBe('stale-discarded')
    await expect(f.reject(0, 'Late review')).rejects.toThrow()
    await f.tick()
    await f.tick()
    expect(new Set(f.starts.slice(1).map(({ operationId }) => operationId)).size).toBe(1)
    expect(f.stage.sessions).toHaveLength(2)
    expect(f.attempts).toHaveLength(2)
    expect(f.stage.attempts).toBe(1)
    expect((await f.handOver(f.starts.length - 1)).outcome).toBe('passed')
  })

  it('repeats an interrupted start word for word after its agent has begun to work', async () => {
    const f = new HandoffRun()
    await f.start({ handoff: { policy: 'evidence-only' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    f.workstreams.faults.failNextStartWorkerWithTimeout = true
    await f.tick()
    f.commit += 1
    f.uncommitted = ['parser.ts']
    await f.tick()
    expect(f.starts).toHaveLength(3)
    expect(f.starts[2]).toEqual(f.starts[1])
    expect(f.stage.sessions).toHaveLength(2)
  })

  it('describes the files again when a start was refused', async () => {
    const f = new HandoffRun()
    await f.start({ handoff: { policy: 'evidence-only' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    f.workstreams.faults.peerOfflineHostIds = new Set([f.starts[0]?.hostId ?? ''])
    await f.tick()
    f.uncommitted = ['parser.ts']
    await f.tick()
    expect(f.starts).toHaveLength(3)
    expect(f.starts[2]?.prompt).toContain('uncommitted changes no check has read')
  })

  it('gives an answered note to a new agent even when the last one could go on', async () => {
    const f = new HandoffRun()
    await f.start({ handoff: { policy: 'continue' } })
    f.output = 'one failure'
    await f.handOver(0)
    await f.answer('keep-trying', 'Try the lexer first')
    await f.tick()
    expect(f.starts).toHaveLength(2)
    expect(f.starts[1]?.prompt).toContain('Try the lexer first')
  })

  it('does not count a send-back as an agent that was lost', async () => {
    const f = new HandoffRun()
    await f.start({ handoff: { policy: 'clean' }, gate: { kind: 'approval' } })
    await f.handOver(0)
    f.loseSession()
    await f.answer('send-back', 'Rename the flag')
    expect(f.starts).toHaveLength(2)
    expect(f.stage.sessions.at(-1)?.relaunchOf).toBeNull()
    expect(f.stage.relaunches).toBe(0)
  })

  it('starts nothing when the run is stopped while the handoff is being prepared', async () => {
    const f = new HandoffRun()
    const [required] = HANDOFF_SCENARIO.resources
    f.sources.readResource = async () => required?.found ?? null
    await f.start({
      handoff: { policy: 'clean', resources: required ? [required.ref] : [] },
      gate: { ...shellGate, attempts: 5 }
    })
    f.output = 'one failure'
    await f.handOver(0)
    f.sources.readResource = async () => {
      await f.engine.stopRun(projectKey, f.runId)
      return required?.found ?? null
    }
    await f.tick()
    await f.tick()
    expect(f.run.status).toBe('stopped')
    expect(f.starts).toHaveLength(1)
  })

  it('waits for the owner when a required input is withdrawn, then starts once it is allowed', async () => {
    const f = new HandoffRun()
    const [required] = HANDOFF_SCENARIO.resources
    if (!required) {
      throw new Error('The scenario has a required input')
    }
    f.sources.readResource = async () => required.found
    await f.start({
      handoff: { policy: 'clean', resources: [required.ref] },
      gate: { ...shellGate, attempts: 5 }
    })
    f.output = 'one failure'
    await f.handOver(0)
    f.sources.readResource = async () => ({ ...required.found, grant: 'withdrawn' })
    await f.tick()
    await f.tick()
    expect(f.starts).toHaveLength(1)
    expect(f.pendingDecision).toMatchObject({
      kind: 'handoff-paused',
      degradedReasons: ['required_grant_withdrawn']
    })
    f.sources.readResource = async () => required.found
    await f.answer('try-again')
    expect(f.starts).toHaveLength(2)
  })

  it('keeps an agent that can continue, and replaces it with less context once it is lost', async () => {
    const f = new HandoffRun()
    await f.start({
      handoff: { policy: 'continue' },
      gate: { ...shellGate, attempts: 9 },
      limits: {
        softMinutes: 30,
        hardMinutes: 60,
        idleMinutes: 10,
        noProgressMinutes: 20,
        relaunches: 1
      }
    })
    f.output = 'one failure'
    await f.handOver(0)
    await f.tick()
    await f.tick()
    expect(f.starts).toHaveLength(1)
    expect(f.stage.keptSession).toEqual({
      attempts: 1,
      requested: 'continue',
      reason: 'requested'
    })

    f.loseSession()
    await f.tick()
    expect(f.starts).toHaveLength(2)
    expect(f.attempts.at(-1)?.policy).toMatchObject({
      requested: 'continue',
      effective: 'handoff',
      reason: 'continue_not_supported'
    })
    f.loseSession()
    await f.tick()
    expect(f.starts).toHaveLength(3)
    f.loseSession()
    await f.tick()
    expect(f.starts).toHaveLength(3)
    expect(f.pendingDecision?.kind).toBe('relaunches-exhausted')
    await f.answer('allow-more')
    expect(f.starts).toHaveLength(4)
  })

  it('passes a rejection on as evidence only when the reviewer it started wrote it', async () => {
    const rejected = async (byReviewer: boolean, policy: HandoffPolicy) => {
      const f = new HandoffRun()
      await f.start({ handoff: { policy }, gate: { kind: 'reviewer' } })
      await f.handOver(0)
      await f.tick()
      expect(f.starts[1]).toMatchObject({ role: 'check' })
      await f.reject(byReviewer ? 1 : null, 'Empty input still fails.')
      await f.handOver(1)
      await f.tick()
      expect(f.starts[2]).toMatchObject({ role: 'work' })
      return f.starts[2]?.prompt ?? ''
    }
    expect(await rejected(true, 'evidence-only')).toContain('Empty input still fails.')
    expect(await rejected(false, 'evidence-only')).not.toContain('Empty input still fails.')
    expect(await rejected(false, 'handoff')).toMatch(
      /not verified:\n[\s\S]*Empty input still fails\./
    )
  })

  it('chooses less context when an adaptive stage stops making progress', async () => {
    const f = new HandoffRun()
    await f.start({ handoff: { policy: 'adaptive' }, gate: { ...shellGate, attempts: 9 } })
    f.output = 'one failure'
    await f.handOver(0)
    await f.tick()
    expect(f.stage.keptSession).toMatchObject({ requested: 'adaptive', reason: 'making_progress' })
    await f.handOver(0)
    await f.tick()
    f.commit += 1
    await f.handOver(1)
    await f.tick()
    f.sources.advice = async () => ({ policy: 'clean', reason: 'repeated_failure' })
    f.commit += 1
    await f.handOver(2)
    await f.tick()
    expect(f.attempts.map(({ policy }) => [policy.effective, policy.reason])).toEqual([
      ['clean', 'first_attempt'],
      ['evidence-only', 'no_progress'],
      ['handoff', 'check_failed_again'],
      ['clean', 'recommended']
    ])
  })

  it('shows a replacement an interrupted write and never clears it for another try', async () => {
    const f = new HandoffRun()
    f.sources.effects = async () => HANDOFF_INTERRUPTED_WRITE.request.effects
    await f.start({ handoff: { policy: 'clean' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    await f.tick()
    expect(f.starts[1]?.prompt).toMatch(
      /Do not issue them again[^\n]*\n- publish-7: MARKER-UNRESOLVED/
    )
    const manifest = f.attempts[1]?.handoff
    if (!manifest) {
      throw new Error('The replacement has no manifest')
    }
    for (const [operation, reason] of Object.entries(HANDOFF_INTERRUPTED_WRITE.expected)) {
      expect(assessHandoffOperation(manifest, operation).reason).toBe(reason)
    }
  })
})
