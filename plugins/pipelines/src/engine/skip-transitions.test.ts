import { describe, expect, it } from 'vitest'
import { FakeWorkstreamsProvider } from '../contracts/fake-workstreams-provider'
import type { ScopeEvent, ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { DefinitionLibrary } from '../library/definition-library'
import { PipelinesDb } from '../store/pipelines-db'
import { PipelineEngine } from './pipeline-engine'
import {
  STARTED_LATER_SKIP_REASON,
  type PipelineRunRecord,
  type StageDecisionRecord,
  type StageSessionBinding
} from './run-state'
import { PipelineRunStore } from './run-store'
import { createFakeScopePort } from './scope-port'
import { readStageSkips } from './skip-facts'
import { applySettledDecisionToRunWithSkips, commitGateEvaluation } from './stage-transitions'

const HEAD = 'a'.repeat(40)
const NOW_ISO = '2023-11-14T22:13:20.000Z'

type GateOptions = { numstat?: string; sourceChanged?: boolean; baseRef?: string | null }

function withSkipCount(stdout: string): string {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0)
  return `${stdout}__QUIRKY_SKIP_LINES__ ${lines.length}\n`
}

function setupEngine(member?: ScopeMember, gateOptions: GateOptions = {}) {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const library = new DefinitionLibrary(db, { persistFiles: false })
  const runs = new PipelineRunStore(db)
  const ws = new FakeWorkstreamsProvider({ nowMs: () => 1700000000000 })
  const scope = createFakeScopePort(ws)
  const gates: GateExecutionPorts = {
    supportsScopeReads: true,
    supportsScopeExecution: true,
    readWorkspaceState: async () => ({
      state: 'git',
      headOid: HEAD,
      dirty: false,
      dirtyPaths: [],
      branch: 'feat/test',
      activeSessions: 0
    }),
    runSnapshot: async (request) => ({
      status: 'completed',
      exitCode: 0,
      timedOut: false,
      stdout: request.command.includes('--numstat')
        ? withSkipCount(gateOptions.numstat ?? '1\t1\tsrc/a.ts\n')
        : '',
      stderr: '',
      headBefore: HEAD,
      headAfter: HEAD,
      sourceChanged: gateOptions.sourceChanged ?? false,
      durationMs: 5
    }),
    inspectRepository: async () =>
      gateOptions.baseRef === null
        ? { state: 'missing' }
        : { state: 'base', baseRef: gateOptions.baseRef ?? 'main' }
  }
  const engine = new PipelineEngine({ runs, library, scope, gates, nowMs: () => 1700000000000 })
  ws.seedScope({
    scopeId: 'ws_1',
    projectKey: 'project:p1',
    members: [
      member ?? {
        memberKey: 'repo-a',
        workspaceId: 'worktree:wt-a',
        hostId: 'local',
        repoId: 'r-a',
        label: 'Repo A',
        kind: 'git',
        ownership: 'owned',
        remote: false
      }
    ]
  })
  return { db, library, runs, ws, scope, gates, engine }
}

function definePipeline(
  library: DefinitionLibrary,
  id: string,
  stages: { id: string; name: string; extra?: Partial<PipelineStage> }[]
): void {
  library.create('project:p1', { id, name: id, starter: 'blank', actor: 'owner' })
  const created = library.get('project:p1', id)!
  const blank = created.definition!.stages[0]!
  library.saveDefinition('project:p1', {
    definition: {
      ...created.definition!,
      stages: stages.map((stage) => ({ ...blank, ...stage.extra, id: stage.id, name: stage.name }))
    },
    expectedRevision: created.revision,
    actor: 'owner'
  })
}

function liveSession(sessionId: string): StageSessionBinding {
  return {
    sessionId,
    role: 'work',
    memberKey: 'repo-a',
    hostId: 'local',
    surface: 'chat',
    agent: 'agent-a',
    model: null,
    family: null,
    castReason: 'test',
    round: null,
    attempt: 1,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: NOW_ISO,
    endedAt: null,
    outcome: ''
  }
}

describe('automatic skips at apply', () => {
  it('skips a folder stage on a folder scope and opens a required stage instead', async () => {
    const folder: ScopeMember = {
      memberKey: 'plain',
      workspaceId: 'folder:f1',
      hostId: 'local',
      repoId: null,
      label: 'Plain',
      kind: 'folder',
      ownership: 'owned',
      remote: false
    }
    const { db, library, engine } = setupEngine(folder)
    definePipeline(library, 'skippy', [
      {
        id: 'folder-stage',
        name: 'Folder Stage',
        extra: { skipConditions: [{ kind: 'workspace-kind', value: 'folder' }] }
      },
      { id: 'work', name: 'Work' }
    ])
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'skippy',
      operationId: 'op-folder-skip'
    })
    expect(run.stages['folder-stage']?.status).toBe('skipped')
    expect(run.stages['folder-stage']?.skippedBy).toBe('condition')
    expect(run.stages['folder-stage']?.skipReason).toBe('workspace uses folder members')
    expect(run.currentStageId).toBe('work')
    db.close()

    const required = setupEngine(folder)
    definePipeline(required.library, 'skippy', [
      {
        id: 'folder-stage',
        name: 'Folder Stage',
        extra: {
          required: true,
          skipConditions: [{ kind: 'workspace-kind', value: 'folder' }]
        }
      },
      { id: 'work', name: 'Work' }
    ])
    const requiredRun = await required.engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'skippy',
      operationId: 'op-required'
    })
    expect(requiredRun.stages['folder-stage']?.status).toBe('open')
    expect(requiredRun.currentStageId).toBe('folder-stage')
    required.db.close()
  })

  it('skips by diff size from snapshot facts, and opens the stage when the source changed', async () => {
    const small = setupEngine()
    definePipeline(small.library, 'skippy', [
      {
        id: 'cleanup',
        name: 'Cleanup',
        extra: { skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }] }
      },
      { id: 'work', name: 'Work' }
    ])
    const skipped = await small.engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'skippy',
      operationId: 'op-diff'
    })
    expect(skipped.stages.cleanup?.status).toBe('skipped')
    expect(skipped.stages.cleanup?.skipReason).toBe('diff under 20 lines (2)')
    expect(skipped.currentStageId).toBe('work')
    small.db.close()

    const changed = setupEngine(undefined, { sourceChanged: true })
    definePipeline(changed.library, 'skippy', [
      {
        id: 'cleanup',
        name: 'Cleanup',
        extra: { skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }] }
      },
      { id: 'work', name: 'Work' }
    ])
    const opened = await changed.engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'skippy',
      operationId: 'op-diff-changed'
    })
    expect(opened.stages.cleanup?.status).toBe('open')
    expect(opened.currentStageId).toBe('cleanup')
    changed.db.close()
  })
})

describe('automatic skips on gate advance', () => {
  it('skips the next stage after a passed gate, and opens it when no gates are supplied', async () => {
    const setup = setupEngine()
    definePipeline(setup.library, 'skippy', [
      { id: 'first', name: 'First' },
      {
        id: 'cleanup',
        name: 'Cleanup',
        extra: { skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }] }
      },
      { id: 'final', name: 'Final' }
    ])
    const applied = await setup.engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'skippy',
      operationId: 'op-advance'
    })
    const run = setup.runs.getRun('project:p1', applied.runId)!
    const first = run.definition.stages.find((stage) => stage.id === 'first')!
    const committed = await commitGateEvaluation({
      runs: setup.runs,
      scope: setup.scope,
      run,
      stage: first,
      evaluation: { outcome: 'passed', results: [], degradedReasons: [], reason: 'ok' },
      outputs: [],
      expectedRevision: run.revision,
      nowIso: NOW_ISO,
      skips: await readStageSkips(setup, run, 1, 'gate')
    })
    expect(committed.outcome).toBe('passed')
    expect(committed.run?.stages.cleanup?.status).toBe('skipped')
    expect(committed.run?.stages.cleanup?.skippedBy).toBe('condition')
    expect(committed.run?.currentStageId).toBe('final')
    setup.db.close()

    const noGates = setupEngine()
    definePipeline(noGates.library, 'skippy', [
      { id: 'first', name: 'First' },
      {
        id: 'cleanup',
        name: 'Cleanup',
        extra: { skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }] }
      },
      { id: 'final', name: 'Final' }
    ])
    const appliedNoGates = await noGates.engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'skippy',
      operationId: 'op-advance-nogates'
    })
    // The apply itself has no later diff stage at the first stage, so reach the same
    // commit without gates: cleanup must simply open.
    const runNoGates = noGates.runs.getRun('project:p1', appliedNoGates.runId)!
    const firstNoGates = runNoGates.definition.stages.find((stage) => stage.id === 'first')!
    const committedNoGates = await commitGateEvaluation({
      runs: noGates.runs,
      scope: noGates.scope,
      run: runNoGates,
      stage: firstNoGates,
      evaluation: { outcome: 'passed', results: [], degradedReasons: [], reason: 'ok' },
      outputs: [],
      expectedRevision: runNoGates.revision,
      nowIso: NOW_ISO,
      skips: await readStageSkips({ scope: noGates.scope }, runNoGates, 1, 'gate')
    })
    expect(committedNoGates.run?.stages.cleanup?.status).toBe('open')
    expect(committedNoGates.run?.currentStageId).toBe('cleanup')
    noGates.db.close()
  })
})

describe('automatic skips on owner settlement', () => {
  async function approvedRun() {
    const setup = setupEngine()
    definePipeline(setup.library, 'skippy', [
      { id: 'ask', name: 'Ask' },
      {
        id: 'cleanup',
        name: 'Cleanup',
        extra: { skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }] }
      },
      { id: 'final', name: 'Final' }
    ])
    const applied = await setup.engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'skippy',
      operationId: 'op-settle'
    })
    const run = setup.runs.getRun('project:p1', applied.runId)!
    const ask = run.definition.stages.find((stage) => stage.id === 'ask')!
    const decision: StageDecisionRecord = {
      decisionId: 'dec-1',
      correlationId: 'corr-1',
      kind: 'stage-approval',
      state: 'pending',
      by: null,
      at: NOW_ISO,
      round: null,
      optionId: null
    }
    run.stages.ask!.status = 'waiting-on-you'
    run.stages.ask!.decisions.push(decision)
    const revision = run.revision
    run.revision = revision + 1
    setup.runs.commitRun(run, revision)
    const event: ScopeEvent = {
      eventId: 'ev-1',
      cursor: 'cur-1',
      scopeId: 'ws_1',
      lifecycleEpoch: run.scopeEpoch,
      membershipRevision: run.membershipRevision,
      at: NOW_ISO,
      kind: 'scope.decision.settled',
      decisionId: 'dec-1',
      correlationId: 'corr-1',
      optionId: 'approve',
      text: null,
      settledBy: 'owner',
      actor: 'owner'
    }
    return { ...setup, run, ask, event }
  }

  it('skips the next stage after an approval, and opens it without gates', async () => {
    const { run, ask, event, ...setup } = await approvedRun()
    const applied2 = await applySettledDecisionToRunWithSkips({
      runs: setup.runs,
      scope: setup.scope,
      gates: setup.gates,
      run,
      stage: ask,
      event,
      nowIso: NOW_ISO,
      answered: { members: [], reads: new Map() }
    })
    expect(applied2).toBe('applied')
    expect(run.stages.ask?.status).toBe('passed')
    expect(run.stages.cleanup?.status).toBe('skipped')
    expect(run.stages.cleanup?.skippedBy).toBe('condition')
    expect(run.currentStageId).toBe('final')
    setup.db.close()
  })

  it('keeps a session that ended while the next stage was being judged', async () => {
    const { run, ask, event, ...setup } = await approvedRun()
    run.stages.ask!.sessions.push(liveSession('sess-1'))
    setup.runs.commitRun(run, run.revision)
    const applied = await applySettledDecisionToRunWithSkips({
      runs: setup.runs,
      scope: setup.scope,
      gates: {
        ...setup.gates,
        runSnapshot: async (request) => {
          const ending = setup.runs.getRun('project:p1', run.runId)!
          ending.stages.ask!.sessions[0]!.endedAt = NOW_ISO
          setup.runs.commitRun(ending, ending.revision)
          return setup.gates.runSnapshot(request)
        }
      },
      run,
      stage: ask,
      event,
      nowIso: NOW_ISO
    })
    expect(applied).toBe('applied')
    expect(run.currentStageId).toBe('final')
    expect(run.stages.ask?.sessions[0]?.endedAt).toBe(NOW_ISO)
    setup.db.close()
  })
})

describe('previous run preservation on switch', () => {
  async function previousRunWithDiscovery(mutate: (run: PipelineRunRecord) => void) {
    const setup = setupEngine()
    definePipeline(setup.library, 'alpha', [
      { id: 'discovery', name: 'Discovery' },
      { id: 'work', name: 'Work' }
    ])
    definePipeline(setup.library, 'beta', [
      { id: 'discovery', name: 'Discovery' },
      { id: 'work', name: 'Work' }
    ])
    const applied = await setup.engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'alpha',
      operationId: 'op-alpha'
    })
    const run = setup.runs.getRun('project:p1', applied.runId)!
    const discovery = run.stages.discovery!
    discovery.status = 'passed'
    discovery.passedBy = 'gate'
    discovery.handoffNote = 'handoff text'
    discovery.outputs = { logic: 'output body' }
    discovery.lockedTest = {
      memberKey: 'repo-a',
      hostId: 'local',
      command: 'pnpm test',
      testFilePath: 'tests/repro.test.ts',
      commitOid: HEAD,
      contentsSha256: 'b'.repeat(64),
      contents: 'test body'
    }
    discovery.openedAt = NOW_ISO
    discovery.finishedAt = NOW_ISO
    mutate(run)
    const revision = run.revision
    run.revision = revision + 1
    setup.runs.commitRun(run, revision)
    const previousRun = setup.runs.getRun('project:p1', applied.runId)!
    await setup.engine.stopRun('project:p1', applied.runId, 'stopped')
    return { ...setup, previousRun }
  }

  it('carries a safely passed stage by name with handoff, outputs and locked test, but no sessions', async () => {
    const { db, engine, previousRun } = await previousRunWithDiscovery(() => undefined)
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'beta',
      operationId: 'op-beta',
      startStageId: 'work',
      previousRun
    })
    const discovery = run.stages.discovery!
    expect(discovery.status).toBe('passed')
    expect(discovery.passedBy).toBe('gate')
    expect(discovery.handoffNote).toBe('handoff text')
    expect(discovery.outputs).toEqual({ logic: 'output body' })
    expect(discovery.lockedTest?.commitOid).toBe(HEAD)
    expect(discovery.sessions).toEqual([])
    expect(discovery.gateResults).toEqual([])
    expect(run.currentStageId).toBe('work')
    db.close()
  })

  it('does not carry a stage whose agent is still live in the previous run', async () => {
    const { db, engine, previousRun } = await previousRunWithDiscovery((run) => {
      run.stages.discovery!.sessions.push(liveSession('sess-live'))
    })
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'beta',
      operationId: 'op-beta-live',
      startStageId: 'work',
      previousRun
    })
    expect(run.stages.discovery?.status).toBe('skipped')
    expect(run.stages.discovery?.skipReason).toBe(STARTED_LATER_SKIP_REASON)
    db.close()
  })

  it('does not carry stale proof, and drops a locked test from another commit', async () => {
    const stale = await previousRunWithDiscovery((run) => {
      run.stages.discovery!.applicability = {
        'repo-a': { applicability: 'stale', reasons: ['input_changed'], at: NOW_ISO }
      }
    })
    const staleRun = await stale.engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'beta',
      operationId: 'op-beta-stale',
      startStageId: 'work',
      previousRun: stale.previousRun
    })
    expect(staleRun.stages.discovery?.status).toBe('skipped')
    stale.db.close()

    const moved = await previousRunWithDiscovery((run) => {
      run.stages.discovery!.lockedTest = {
        ...run.stages.discovery!.lockedTest!,
        commitOid: 'c'.repeat(40)
      }
    })
    const movedRun = await moved.engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'beta',
      operationId: 'op-beta-moved',
      startStageId: 'work',
      previousRun: moved.previousRun
    })
    expect(movedRun.stages.discovery?.status).toBe('passed')
    expect(movedRun.stages.discovery?.lockedTest).toBeNull()
    moved.db.close()
  })
})
