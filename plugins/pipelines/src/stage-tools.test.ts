import type { Context } from '@quirky/plugin-sdk'
import { describe, expect, it, vi } from 'vitest'
import { pipelineStageSchema } from './domain/pipeline-schema'
import type { PipelineRunRecord } from './engine/run-state'
import type { StageLaunchResult } from './engine/stage-launch'
import type { GateExecutionPorts } from './gates/gate-evaluator'
import {
  StageToolError,
  handoffStageTool,
  launchStageTool,
  showStageTool,
  skipStageTool,
  type StageToolDeps
} from './stage-tools'

const PROJECT = 'project:p1'

const stageDef = pipelineStageSchema.parse({
  id: 'build',
  name: 'Build',
  prompt: 'Build the thing.',
  skill: null,
  required: true,
  gate: { kind: 'orchestrator' },
  inputs: [{ stageId: 'plan', output: 'spec' }],
  outputs: [{ key: 'code', path: 'src/x.js' }]
})

function fakeRun(overrides: Record<string, unknown> = {}): PipelineRunRecord {
  const run = {
    runId: 'run1',
    pipelineId: 'feature',
    pipelineName: 'Feature',
    projectKey: PROJECT,
    scopeId: 'ws1',
    scopeEpoch: 1,
    status: 'running',
    revision: 2,
    currentStageId: 'build',
    oneOff: null,
    lease: { leaseId: 'lease1', token: 'tok1' },
    definition: {
      id: 'feature',
      name: 'Feature',
      stages: [{ id: 'plan', name: 'Plan', inputs: [] }, stageDef]
    },
    stages: {
      plan: {
        status: 'passed',
        round: 0,
        attempts: 1,
        relaunches: 0,
        handoffNote: 'Plan handoff',
        outputs: { spec: 'docs/spec.md' },
        sessions: [],
        decisions: [],
        verdicts: [],
        gateResults: [],
        extraRounds: 0,
        extraAttempts: 0,
        extraRelaunches: 0,
        declaredTest: null
      },
      build: {
        status: 'open',
        round: 1,
        attempts: 0,
        relaunches: 0,
        handoffNote: null,
        outputs: {},
        sessions: [{ sessionId: 'worker1', role: 'work', memberKey: 'home', endedAt: null }],
        decisions: [],
        verdicts: [],
        gateResults: [],
        extraRounds: 0,
        extraAttempts: 0,
        extraRelaunches: 0,
        declaredTest: null
      }
    }
  }
  // SAFETY: a partial run record carrying only the fields stage tools read.
  return { ...run, ...overrides } as unknown as PipelineRunRecord
}

type LaunchCallInput = {
  runId: string
  stageId: string
  memberKey: string
  role: string
  operationId: string
  promptOverride?: string
  relaunchOf?: string | null
}

function fakeDeps(
  run: PipelineRunRecord,
  launchResult: StageLaunchResult = { status: 'started', sessionId: 'sess1' }
) {
  const launchStageWorker = vi.fn(async function (_projectKey: string, _input: LaunchCallInput) {
    return launchResult
  })
  const requestDecision = vi.fn(async function (
    _projectKey: string,
    _input: { operationId: string; floor: string; body: string }
  ) {
    return { status: 'filed' as const, decisionId: 'dec1', operationId: 'op' }
  })
  const report = vi.fn(async function (_projectKey: string, _input: { kind: string }) {
    return { status: 'recorded' as const }
  })
  const scope = {
    get: async function () {
      return {
        found: true as const,
        snapshot: {
          scopeId: 'ws1',
          lifecycleEpoch: 1,
          orchestratorSessionId: 'coord1',
          members: [
            { memberKey: 'home', hostId: 'local', ownership: 'home' },
            { memberKey: 'svc', hostId: 'local', ownership: 'owned' }
          ]
        }
      }
    },
    requestDecision,
    report
  }
  const runs = {
    getRun: function (_projectKey: string, _runId: string) {
      return run
    },
    getActiveRunByScope: function (_projectKey: string, _scopeId: string) {
      return run
    },
    commitRun: vi.fn(function (next: PipelineRunRecord) {
      Object.assign(run, next)
      return next
    })
  }
  const gates = {} as GateExecutionPorts
  // SAFETY: fakes implement only the ports stage tools call.
  const deps = {
    runs,
    scope,
    engine: { launchStageWorker },
    gates
  } as unknown as StageToolDeps
  return { deps, runs, launchStageWorker, requestDecision, report }
}

function contextWith(session: string | null, kind: string = 'local-cli'): Context {
  const context = {
    invocation: {
      kind,
      subject: 'agent',
      projectKeys: [PROJECT],
      source: session ? { agent: 'claude', session, workspace: 'folder:home' } : undefined
    }
  }
  return context as Context
}

describe('stage_show', function () {
  it('shows stage, state, resolved inputs and previous handoff to the coordinator', async function () {
    const run = fakeRun()
    const f = fakeDeps(run)
    const view = await showStageTool(f.deps, contextWith('coord1'), PROJECT, { scopeId: 'ws1' })
    expect(view.stage.id).toBe('build')
    expect(view.state.status).toBe('open')
    expect(view.previousHandoff).toBe('Plan handoff')
    expect(view.resolvedInputs).toEqual([{ stageId: 'plan', output: 'spec', path: 'docs/spec.md' }])
  })

  it('refuses a stranger session', async function () {
    const f = fakeDeps(fakeRun())
    await expect(
      showStageTool(f.deps, contextWith('someone-else'), PROJECT, { scopeId: 'ws1' })
    ).rejects.toBeInstanceOf(StageToolError)
  })
})

describe('stage_launch', function () {
  it('launches through the engine with side prompt, brief and no enabledAgents', async function () {
    const f = fakeDeps(fakeRun())
    const result = await launchStageTool(f.deps, contextWith('coord1'), PROJECT, {
      scopeId: 'ws1',
      role: 'work',
      memberKey: 'svc',
      brief: 'Build the button.'
    })
    expect(result).toMatchObject({ ok: true, sessionId: 'sess1', memberKey: 'svc' })
    const call = f.launchStageWorker.mock.calls[0]![1]
    expect(call.memberKey).toBe('svc')
    expect(call.promptOverride).toContain('Build the thing.')
    expect(call.promptOverride).toContain('Build the button.')
    expect(Object.hasOwn(call, 'enabledAgents')).toBe(false)
    expect(String(call.operationId)).toMatch(/^stage_launch_[0-9a-f]{32}$/)
  })

  it('refuses a non-coordinator, a one-off run and a non-current stage', async function () {
    const f = fakeDeps(fakeRun())
    await expect(
      launchStageTool(f.deps, contextWith('worker1'), PROJECT, {
        scopeId: 'ws1',
        role: 'work',
        brief: 'Go.'
      })
    ).rejects.toMatchObject({ code: 'coordinator_only' })
    expect(f.launchStageWorker).not.toHaveBeenCalled()
    const oneOff = fakeDeps(fakeRun({ oneOff: { id: 'oo1' } }))
    await expect(
      launchStageTool(oneOff.deps, contextWith('coord1'), PROJECT, {
        scopeId: 'ws1',
        role: 'work',
        brief: 'Go.'
      })
    ).rejects.toMatchObject({ code: 'one_off_not_supported' })
    await expect(
      launchStageTool(f.deps, contextWith('coord1'), PROJECT, {
        scopeId: 'ws1',
        stageId: 'plan',
        role: 'work',
        brief: 'Go.'
      })
    ).rejects.toMatchObject({ code: 'stage_not_current' })
  })

  it('maps a filed launch decision instead of pretending success', async function () {
    const f = fakeDeps(fakeRun(), { status: 'decision-filed', decisionId: 'dec9' })
    const result = await launchStageTool(f.deps, contextWith('coord1'), PROJECT, {
      scopeId: 'ws1',
      role: 'work',
      brief: 'Go.'
    })
    expect(result).toMatchObject({ ok: false, code: 'decision_filed', decisionId: 'dec9' })
  })
})

describe('stage_skip_request and stage_handoff', function () {
  it('files a skip decision, keeping a required stage the owner filing', async function () {
    const f = fakeDeps(fakeRun())
    const result = await skipStageTool(f.deps, contextWith('coord1'), PROJECT, {
      scopeId: 'ws1',
      reason: 'docs only'
    })
    expect(result).toMatchObject({ ok: true, decisionId: 'dec1', required: true })
    const sent = f.requestDecision.mock.calls[0]![1]
    expect(sent.floor).toBe('required-stage')
    expect(String(sent.body)).toContain('docs only')
  })

  it('records handoff from the coordinator and wakes it from a bound worker', async function () {
    const run = fakeRun()
    const f = fakeDeps(run)
    const byCoordinator = await handoffStageTool(f.deps, contextWith('coord1'), PROJECT, {
      scopeId: 'ws1',
      note: 'Built it',
      outputs: { code: 'src/x.js' },
      testCommand: 'pnpm test',
      testFile: 'x.test.ts'
    })
    expect(byCoordinator.outputs).toEqual({ code: 'src/x.js' })
    expect(run.stages.build?.handoffNote).toBe('Built it')
    expect(run.stages.build?.declaredTest?.command).toBe('pnpm test')
    expect(f.report).not.toHaveBeenCalled()
    const byWorker = await handoffStageTool(f.deps, contextWith('worker1'), PROJECT, {
      scopeId: 'ws1',
      note: 'Worker note'
    })
    expect(byWorker.handoffNote).toBe('Worker note')
    expect(f.report).toHaveBeenCalled()
    const reportInput = f.report.mock.calls[0]![1]
    expect(reportInput.kind).toBe('stage-handoff')
  })

  it('keeps the locked reproduction test when a fix stage names another', async function () {
    const run = fakeRun()
    run.definition.stages[1] = pipelineStageSchema.parse({
      ...stageDef,
      gate: { kind: 'evidence', check: 'fails-at-base-passes-now' }
    })
    run.stages.build!.lockedTest = {
      memberKey: 'home',
      hostId: 'local',
      command: 'pnpm test',
      testFilePath: 'x.test.ts',
      commitOid: 'abc',
      contentsSha256: 'def',
      contents: 'locked'
    }
    await handoffStageTool(fakeDeps(run).deps, contextWith('worker1'), PROJECT, {
      scopeId: 'ws1',
      note: 'Fixed',
      testCommand: 'pnpm test easy',
      testFile: 'easy.test.ts'
    })
    expect(run.stages.build!.handoffNote).toBe('Fixed')
    expect(run.stages.build!.declaredTest).toBeNull()
  })

  it('keeps a session that ended while the declared test was read', async function () {
    const stored = fakeRun()
    stored.definition.stages[1] = pipelineStageSchema.parse({
      ...stageDef,
      gate: { kind: 'evidence', check: 'test-fails-now' }
    })
    const { deps } = fakeDeps(stored)
    vi.spyOn(deps.runs, 'getActiveRunByScope').mockImplementation(() => structuredClone(stored))
    vi.spyOn(deps.runs, 'getRun').mockImplementation(() => structuredClone(stored))
    deps.gates.runSnapshot = async () => {
      stored.stages.build!.sessions[0]!.endedAt = '2026-12-31T00:00:00.000Z'
      return { status: 'unavailable', reason: 'folder_workspace' }
    }
    await handoffStageTool(deps, contextWith('worker1'), PROJECT, {
      scopeId: 'ws1',
      note: 'Reproduced',
      testCommand: 'pnpm test',
      testFile: 'x.test.ts',
      memberKey: 'home'
    })
    expect(stored.stages.build!.handoffNote).toBe('Reproduced')
    expect(stored.stages.build!.sessions[0]!.endedAt).toBe('2026-12-31T00:00:00.000Z')
  })

  it('never shows locked test contents or launch tokens', async function () {
    const run = fakeRun()
    const build = run.stages.build
    if (build) {
      build.lockedTest = {
        memberKey: 'home',
        hostId: 'local',
        command: 'pnpm test',
        testFilePath: 'x.test.ts',
        commitOid: 'abc',
        contentsSha256: 'def',
        contents: 'SECRET-LOCKED-CONTENTS'
      }
      build.sessions[0] = {
        ...build.sessions[0]!,
        launchOperationId: 'secret-launch-token'
      } as (typeof build.sessions)[number]
    }
    const f = fakeDeps(run)
    const view = await showStageTool(f.deps, contextWith('coord1'), PROJECT, { scopeId: 'ws1' })
    expect(JSON.stringify(view)).not.toContain('SECRET-LOCKED-CONTENTS')
    expect(JSON.stringify(view)).not.toContain('secret-launch-token')
    expect(view.state.lockedTest?.contentsSha256).toBe('def')
  })

  it('refuses launch for interactive, waiting and check-then-fix ordering violations', async function () {
    const interactiveStage = pipelineStageSchema.parse({
      id: 'build',
      name: 'Build',
      interactive: true,
      gate: { kind: 'orchestrator' },
      prompt: 'Build.'
    })
    const interactiveRun = fakeRun()
    interactiveRun.definition.stages = [interactiveRun.definition.stages[0]!, interactiveStage]
    const fi = fakeDeps(interactiveRun)
    await expect(
      launchStageTool(fi.deps, contextWith('coord1'), PROJECT, {
        scopeId: 'ws1',
        role: 'work',
        brief: 'Go.'
      })
    ).rejects.toMatchObject({ code: 'interactive_engine_launched' })
    const waitingRun = fakeRun()
    waitingRun.stages.build!.status = 'waiting-on-you'
    const fw = fakeDeps(waitingRun)
    await expect(
      launchStageTool(fw.deps, contextWith('coord1'), PROJECT, {
        scopeId: 'ws1',
        role: 'work',
        brief: 'Go.'
      })
    ).rejects.toMatchObject({ code: 'stage_not_open' })
    const roundsStage = pipelineStageSchema.parse({
      id: 'build',
      name: 'Build',
      gate: { kind: 'orchestrator' },
      prompt: 'Build.',
      rounds: {
        mode: 'check-then-fix',
        max: 3,
        check: { cast: null, skill: null, prompt: 'Check it.' },
        fix: { cast: null, skill: null, prompt: 'Fix it.' }
      }
    })
    const roundsRun = fakeRun()
    roundsRun.definition.stages = [roundsRun.definition.stages[0]!, roundsStage]
    const fr = fakeDeps(roundsRun)
    await expect(
      launchStageTool(fr.deps, contextWith('coord1'), PROJECT, {
        scopeId: 'ws1',
        role: 'fix',
        brief: 'Go.'
      })
    ).rejects.toMatchObject({ code: 'round_check_required' })
    await expect(
      launchStageTool(fr.deps, contextWith('coord1'), PROJECT, {
        scopeId: 'ws1',
        role: 'work',
        brief: 'Go.'
      })
    ).rejects.toMatchObject({ code: 'invalid_role' })
  })

  it('refuses an ended bound worker, undeclared outputs and an invalid operation id', async function () {
    const run = fakeRun()
    run.stages.build!.sessions[0]!.endedAt = '2026-01-01T00:00:00Z'
    const f = fakeDeps(run)
    await expect(
      handoffStageTool(f.deps, contextWith('worker1'), PROJECT, {
        scopeId: 'ws1',
        note: 'Late note'
      })
    ).rejects.toMatchObject({ code: 'caller_not_allowed' })
    const f2 = fakeDeps(fakeRun())
    await expect(
      handoffStageTool(f2.deps, contextWith('coord1'), PROJECT, {
        scopeId: 'ws1',
        note: 'Note',
        outputs: { motherboard: 'src/x.js' }
      })
    ).rejects.toMatchObject({ code: 'undeclared_output' })
    await expect(
      launchStageTool(f2.deps, contextWith('coord1'), PROJECT, {
        scopeId: 'ws1',
        role: 'work',
        brief: 'Go.',
        operationId: 'bad/id/with/slashes'
      })
    ).rejects.toThrow()
  })

  it('refuses handoff from a stranger', async function () {
    const f = fakeDeps(fakeRun())
    await expect(
      handoffStageTool(f.deps, contextWith('stranger'), PROJECT, {
        scopeId: 'ws1',
        note: 'Nope'
      })
    ).rejects.toMatchObject({ code: 'caller_not_allowed' })
  })
})
