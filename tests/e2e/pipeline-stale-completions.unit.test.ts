import type { Context } from '@quirky/plugin-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { requestSchema } from '../../src/shared/plugins/plugin-workflows'
import { WorkstreamClose } from '../../plugins/workstreams/src/domain/workstream-close'
import { WorkstreamCoordination } from '../../plugins/workstreams/src/domain/workstream-coordination'
import { WorkstreamDecisions } from '../../plugins/workstreams/src/domain/workstream-decisions'
import { WorkstreamLifecycle } from '../../plugins/workstreams/src/domain/workstream-lifecycle'
import { WorkstreamsScopeProvider } from '../../plugins/workstreams/src/providers/scope-provider'
import { WorkstreamsDb } from '../../plugins/workstreams/src/store/workstreams-db'
import { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import { createRequestScopePort } from '../../plugins/pipelines/src/engine/scope-port'
import { resumeWaitingStages } from '../../plugins/pipelines/src/engine/waiting-stage-resume'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import { syncScopeEvents } from '../../plugins/pipelines/src/worker-scope-events'

const projectKey = 'project:stale'
const head = 'a'.repeat(40)
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

type Boundary =
  | 'scope.get'
  | 'scope.requestDecision'
  | 'scope.testMetadata'
  | 'readState'
  | 'snapshot'

async function setup() {
  const db = new WorkstreamsDb(':memory:')
  const pipelinesDb = new PipelinesDb(':memory:', { inMemory: true })
  cleanups.push(() => {
    db.close()
    pipelinesDb.close()
  })
  const lifecycle = new WorkstreamLifecycle(db, {})
  const decisions = new WorkstreamDecisions(db, {})
  const provider = new WorkstreamsScopeProvider(
    db,
    lifecycle,
    new WorkstreamCoordination(db, {}),
    decisions,
    {}
  )

  const deferred = () => {
    let resolve = () => {}
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    return { promise, resolve }
  }
  const holds: {
    boundary: Boundary
    skip: number
    entered: ReturnType<typeof deferred>
    resume: ReturnType<typeof deferred>
  }[] = []
  const hold = (boundary: Boundary, skip = 0) => {
    const held = {
      boundary,
      skip,
      entered: deferred(),
      resume: deferred()
    }
    holds.push(held)
    return held
  }
  const cross = async (boundary: Boundary) => {
    const index = holds.findIndex((held) => held.boundary === boundary)
    const held = holds[index]
    if (!held || held.skip-- > 0) {
      return
    }
    holds.splice(index, 1)
    held.entered.resolve()
    await held.resume.promise
  }
  const failures: { boundary: Boundary; skip: number; after: boolean }[] = []
  const fail = (boundary: Boundary, skip = 0, after = false) => {
    failures.push({ boundary, skip, after })
  }
  const lose = (name: string, after: boolean) => {
    const index = failures.findIndex((f) => f.boundary === name && f.after === after)
    const failure = failures[index]
    if (failure && failure.skip-- <= 0) {
      failures.splice(index, 1)
      throw new Error('peer disconnected')
    }
  }

  const reports: string[] = []
  const filedIds: string[] = []
  const send: Context['requests']['send'] = async (request) => {
    const { name, input, projectKey: key } = requestSchema.parse(request)
    lose(name, false)
    let result: unknown
    switch (name) {
      case 'scope.acquire':
        result = await provider.acquire(key, 'quirky.pipelines', input)
        break
      case 'scope.get':
        result = provider.get(key, input)
        break
      case 'scope.changes':
        result = provider.changes(key, input)
        break
      case 'scope.report': {
        result = provider.report(key, input)
        reports.push(z.object({ kind: z.string() }).parse(input).kind)
        break
      }
      case 'scope.release':
        result = await provider.release(key, input)
        break
      case 'scope.requestDecision':
        filedIds.push(z.object({ operationId: z.string() }).parse(input).operationId)
        result = await provider.requestDecision(key, input)
        break
      case 'scope.testMetadata':
        result = {
          status: 'read',
          facts: {
            node: { hasTestScript: true, packageManager: 'pnpm@10' },
            python: null,
            cargo: null,
            lockfiles: ['pnpm-lock.yaml'],
            unreadable: []
          }
        }
        break
      default:
        throw new Error(`Unexpected request: ${name}`)
    }
    if (name === 'scope.get' || name === 'scope.requestDecision' || name === 'scope.testMetadata') {
      await cross(name)
    }
    lose(name, true)
    return { available: true, result: z.record(z.string(), z.unknown()).parse(result) }
  }

  let exitCode = 0
  const gates: GateExecutionPorts = {
    async readWorkspaceState() {
      await cross('readState')
      return {
        state: 'git',
        headOid: head,
        dirty: false,
        dirtyPaths: [],
        branch: 'feature',
        activeSessions: 0
      }
    },
    async runSnapshot() {
      const code = exitCode
      await cross('snapshot')
      return {
        status: 'completed',
        exitCode: code,
        timedOut: false,
        stdout: '',
        stderr: '',
        headBefore: head,
        headAfter: head,
        sourceChanged: false,
        durationMs: 1
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the request port only sends.
  const scope = createRequestScopePort({ requests: { send } as Context['requests'] })
  const runs = new PipelineRunStore(pipelinesDb)
  const library = new DefinitionLibrary(pipelinesDb, { persistFiles: false })
  const newEngine = () => new PipelineEngine({ runs, library, scope, gates })
  const engine = newEngine()

  const created = await lifecycle.create({
    operationId: 'create',
    projectKey,
    name: 'Stale completions',
    goal: 'goal',
    liaisonEnabled: false,
    launchOrchestrator: false
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const scopeId = created.workstream.id
  const workstream = () => db.getWorkstream(projectKey, scopeId)!
  const attach = (id: string) =>
    lifecycle.attachMember({
      projectKey,
      workstreamId: scopeId,
      expectedRevision: workstream().revision,
      workspaceId: `worktree:${id}`,
      hostId: 'local',
      label: id,
      isFolder: false,
      repoId: 'repo'
    })
  await attach('one')

  const apply = (startStageId: string, operationId = 'apply') =>
    engine.apply(projectKey, { scopeId, pipelineId: 'feature', operationId, startStageId })
  const switchTo = (startStageId: string, operationId = 'switch') =>
    engine.switchPipeline(projectKey, {
      scopeId,
      pipelineId: 'feature',
      operationId,
      startStageId
    })
  const readRun = (runId: string) => runs.getRun(projectKey, runId)!
  const stage = (runId: string, stageId: string) => readRun(runId).stages[stageId]!
  const advance = (runId: string, stageId: string, by = engine) =>
    by.advanceStage(projectKey, { runId, stageId })
  const sync = () => syncScopeEvents(projectKey, { runs, engine, scope }, Date.now() + 5_000)
  const answer = async (optionId: string, index = -1) => {
    const decision = workstream().decisions.at(index)!
    await decisions.settleDecision({
      projectKey,
      workstreamId: scopeId,
      decisionId: decision.id,
      optionId,
      actor: 'owner',
      role: 'owner'
    })
  }
  const closeAndReopen = async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a preview and commit only inspect workspaces here.
    const workspaces = {
      inspect: async () => ({
        state: 'git',
        kind: 'git',
        exists: true,
        headOid: head,
        dirty: false,
        dirtyFileCount: 0,
        unpushedCommits: 0,
        isMainWorktree: false,
        branch: 'feature',
        activeSessions: 0
      })
    } as unknown as Context['workspaces']
    const close = new WorkstreamClose(db, { workspaces })
    const target = { projectKey, workstreamId: scopeId }
    const preview = await close.preview(target)
    if (!preview.ok) {
      throw new Error(preview.reason)
    }
    await close.commit({
      ...target,
      operationId: 'close',
      previewId: preview.preview.previewId,
      removeMemberKeys: [],
      allowActiveLeaseForce: true
    })
    await lifecycle.reopen(target)
  }

  /** A one-off run whose only stage needs a skill, so its first launch files a question. */
  const applyOneOffNeedingSkill = () => {
    const blank = library.create(projectKey, { id: 'gated', starter: 'blank', actor: 'test' })
    library.saveYaml(projectKey, {
      id: blank.id,
      rawYaml: blank.rawYaml.replace('skill: null', 'skill: house-style'),
      expectedRevision: blank.revision,
      actor: 'test'
    })
    return engine.apply(projectKey, {
      scopeId,
      pipelineId: blank.id,
      operationId: 'one-off',
      oneOff: {
        workspaceId: 'worktree:one',
        hostId: 'local',
        workspaceLabel: 'one',
        goal: 'goal',
        startedBy: 'user',
        outcome: null,
        prUrl: null,
        trackerRef: null
      }
    })
  }
  const tick = async () => {
    await sync()
    await resumeWaitingStages(projectKey, { runs, engine, scope }, Date.now() + 5_000)
  }

  return {
    provider,
    applyOneOffNeedingSkill,
    tick,
    engine,
    newEngine,
    runs,
    scopeId,
    hold,
    fail,
    reports,
    filedIds,
    apply,
    switchTo,
    readRun,
    stage,
    advance,
    sync,
    answer,
    attach,
    closeAndReopen,
    workstream,
    releaseLease: async (runId: string) => {
      const { lease } = readRun(runId)
      await scope.release(projectKey, {
        operationId: 'expire',
        leaseId: lease!.leaseId,
        token: lease!.token,
        scopeId,
        outcome: 'failed',
        prUrl: null
      })
    },
    setExitCode: (code: number) => {
      exitCode = code
    }
  }
}

type Fixture = Awaited<ReturnType<typeof setup>>

const replace: Record<string, (f: Fixture, runId: string) => Promise<string>> = {
  switch: async (f) => (await f.switchTo('implement')).runId,
  stop: async (f, runId) => {
    await f.engine.stopRun(projectKey, runId)
    return runId
  },
  'stop then new apply': async (f, runId) => {
    await f.engine.stopRun(projectKey, runId)
    return (await f.apply('implement', 'again')).runId
  }
}

describe('a gate check that finishes late', () => {
  it.each(Object.keys(replace))(
    'changes nothing after a %s during the check, the test command lookup or either scope read',
    async (change) => {
      for (const [boundary, skip] of [
        ['snapshot', 0],
        ['scope.testMetadata', 0],
        ['scope.get', 0],
        ['scope.get', 1]
      ] as const) {
        const f = await setup()
        const run = await f.apply('implement')
        const held = f.hold(boundary, skip)
        const late = f.advance(run.runId, 'implement')
        await held.entered.promise
        const nextId = await replace[change]!(f, run.runId)
        const before = f.readRun(nextId)
        held.resume.resolve()

        await expect(late).resolves.toMatchObject({ outcome: 'stale-discarded' })
        expect(f.readRun(nextId)).toEqual(before)
        expect(f.stage(run.runId, 'implement').gateResults).toEqual([])
        expect(f.reports).not.toContain('stage-passed')
        expect(f.workstream().decisions).toEqual([])
      }
    }
  )

  it('leaves the replacement alone across a real close and reopen, then passes it once', async () => {
    const f = await setup()
    const run = await f.apply('implement')
    const held = f.hold('snapshot')
    const late = f.advance(run.runId, 'implement')
    await held.entered.promise
    await f.closeAndReopen()
    await f.sync()
    const next = await f.apply('implement', 'again')
    const before = f.readRun(next.runId)
    held.resume.resolve()

    await expect(late).resolves.toMatchObject({ outcome: 'stale-discarded' })
    expect(f.readRun(next.runId)).toEqual(before)
    await expect(f.advance(next.runId, 'implement')).resolves.toMatchObject({ outcome: 'passed' })
    expect(f.stage(next.runId, 'implement').gateResults).toHaveLength(1)
    expect(f.reports.filter((kind) => kind === 'stage-passed')).toHaveLength(1)
  })

  it('counts a duplicate advance once', async () => {
    const f = await setup()
    const run = await f.apply('implement')
    const together = await Promise.allSettled([
      f.advance(run.runId, 'implement'),
      f.advance(run.runId, 'implement')
    ])
    expect(together).toMatchObject([
      { status: 'fulfilled', value: { outcome: 'passed' } },
      { status: 'rejected', reason: { message: 'stage_gate_in_progress' } }
    ])
    await expect(f.advance(run.runId, 'implement')).resolves.toMatchObject({
      outcome: 'stale-discarded'
    })
    expect(f.stage(run.runId, 'implement').gateResults).toHaveLength(1)
    expect(f.reports.filter((kind) => kind === 'stage-passed')).toHaveLength(1)
  })
})

describe('an interrupted gate check', () => {
  it.each([
    ['implement', 'open'],
    ['review', 'in-round']
  ])('reopens %s when the second scope read fails', async (stageId, status) => {
    const f = await setup()
    const run = await f.apply(stageId)
    if (stageId === 'review') {
      await f.engine.recordReviewerVerdict(projectKey, {
        runId: run.runId,
        stageId,
        bySessionId: 'reviewer',
        status: 'pass',
        summary: 'ok'
      })
    }
    f.fail('scope.get', 1)
    await expect(f.advance(run.runId, stageId)).rejects.toThrow('peer disconnected')
    expect(f.stage(run.runId, stageId).status).toBe(status)
    await expect(f.advance(run.runId, stageId)).resolves.toMatchObject({ outcome: 'passed' })
  })

  it('returns a round stage to its round when membership changes during the check', async () => {
    const f = await setup()
    const run = await f.apply('review')
    await f.engine.recordReviewerVerdict(projectKey, {
      runId: run.runId,
      stageId: 'review',
      bySessionId: 'reviewer',
      status: 'pass',
      summary: 'ok'
    })
    const held = f.hold('readState')
    const late = f.advance(run.runId, 'review')
    await held.entered.promise
    await f.attach('two')
    held.resume.resolve()
    await expect(late).resolves.toMatchObject({ outcome: 'stale-discarded' })
    expect(f.stage(run.runId, 'review').status).toBe('in-round')
  })

  it('checks again when no running check owns the checking-gate, but not while one does', async () => {
    const f = await setup()
    const run = await f.apply('implement')
    const held = f.hold('snapshot')
    const live = f.advance(run.runId, 'implement')
    await held.entered.promise
    await expect(f.advance(run.runId, 'implement', f.newEngine())).rejects.toThrow(
      'stage_gate_in_progress'
    )
    held.resume.resolve()
    await live

    // what a killed worker leaves behind
    const orphan = f.readRun(run.runId)
    orphan.stages.simplify!.status = 'checking-gate'
    orphan.revision += 1
    f.runs.commitRun(orphan)
    await expect(f.advance(run.runId, 'simplify', f.newEngine())).resolves.toMatchObject({
      outcome: 'passed'
    })
  })
})

describe('a decision request with a late or lost reply', () => {
  it('files one card when a duplicate advance arrives while the request is in flight', async () => {
    const f = await setup()
    const run = await f.apply('discovery')
    const held = f.hold('scope.requestDecision')
    const first = f.advance(run.runId, 'discovery')
    await held.entered.promise
    await expect(f.advance(run.runId, 'discovery')).resolves.toMatchObject({
      outcome: 'needs-approval'
    })
    held.resume.resolve()
    await first
    expect(f.workstream().decisions).toHaveLength(1)
    expect(f.stage(run.runId, 'discovery').decisions).toMatchObject([{ state: 'pending' }])
    expect(f.stage(run.runId, 'discovery').filing).toBeNull()
  })

  it('does not run a retry past a card that is still being filed', async () => {
    const f = await setup()
    const run = await f.apply('implement')
    f.setExitCode(1)
    await f.advance(run.runId, 'implement')
    await f.advance(run.runId, 'implement')
    const held = f.hold('scope.requestDecision')
    const third = f.advance(run.runId, 'implement')
    await held.entered.promise
    f.setExitCode(0)
    await expect(f.advance(run.runId, 'implement')).resolves.toMatchObject({
      outcome: 'needs-approval'
    })
    held.resume.resolve()
    await third
    expect(f.readRun(run.runId).currentStageId).toBe('implement')
    expect(f.stage(run.runId, 'implement').status).toBe('waiting-on-you')
    expect(f.workstream().decisions).toHaveLength(1)
  })

  it('keeps an answer that arrives before the filing reply', async () => {
    const f = await setup()
    const run = await f.apply('discovery')
    const held = f.hold('scope.requestDecision')
    const advancing = f.advance(run.runId, 'discovery')
    await held.entered.promise
    await f.answer('approve')
    await f.sync()
    held.resume.resolve()
    await advancing
    await f.sync()
    expect(f.readRun(run.runId).currentStageId).toBe('tech-spec')
    expect(f.stage(run.runId, 'discovery')).toMatchObject({
      status: 'passed',
      filing: null,
      decisions: [{ state: 'settled', optionId: 'approve' }]
    })
  })

  it('re-sends the same request after a lost reply', async () => {
    const f = await setup()
    const run = await f.apply('discovery')
    f.fail('scope.requestDecision', 0, true)
    await expect(f.advance(run.runId, 'discovery')).rejects.toThrow('peer disconnected')
    await expect(f.advance(run.runId, 'discovery')).resolves.toMatchObject({
      outcome: 'needs-approval'
    })
    expect(new Set(f.filedIds).size).toBe(1)
    expect(f.workstream().decisions).toHaveLength(1)
    expect(f.stage(run.runId, 'discovery').decisions).toMatchObject([{ state: 'pending' }])
  })

  it('applies an approval of a card whose reply was lost, without filing a second', async () => {
    const f = await setup()
    const run = await f.apply('discovery')
    f.fail('scope.requestDecision', 0, true)
    await expect(f.advance(run.runId, 'discovery')).rejects.toThrow('peer disconnected')
    await f.answer('approve')
    await f.sync()
    await expect(f.advance(run.runId, 'discovery')).resolves.toMatchObject({
      outcome: 'stale-discarded'
    })
    expect(f.readRun(run.runId).currentStageId).toBe('tech-spec')
    expect(f.workstream().decisions).toHaveLength(1)
  })

  it.each([
    ['request', false],
    ['reply', true]
  ])('re-sends a one-off question from the background tick after a lost %s', async (_, after) => {
    const f = await setup()
    const run = await f.applyOneOffNeedingSkill()
    f.fail('scope.requestDecision', 0, after)
    // no agent is running to call advance, so only the tick can repair this
    await f.tick()
    await f.tick()
    await f.tick()
    expect(new Set(f.filedIds).size).toBe(1)
    expect(f.workstream().decisions).toHaveLength(1)
    expect(f.stage(run.runId, 'work')).toMatchObject({
      status: 'waiting-on-you',
      filing: null,
      decisions: [{ kind: 'missing-skill', state: 'pending' }]
    })
  })

  it('asks under a new operation id after a refusal', async () => {
    const f = await setup()
    const run = await f.apply('discovery')
    await f.releaseLease(run.runId)
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(f.advance(run.runId, 'discovery')).rejects.toThrow('decision_refused:')
      expect(f.stage(run.runId, 'discovery')).toMatchObject({ status: 'open', filing: null })
    }
    expect(new Set(f.filedIds).size).toBe(2)
  })
})

describe('a follow-up question after the scope lease expired', () => {
  it('is refused once somebody else has leased the scope, even if they have finished', async () => {
    const f = await setup()
    const run = await f.apply('discovery')
    await f.advance(run.runId, 'discovery')
    await f.answer('approve')
    const lease = f.readRun(run.runId).lease!
    const { membershipRevision, lifecycleEpoch } = f.workstream()
    const ask = (operationId: string) =>
      f.provider.requestDecision(projectKey, {
        operationId,
        leaseId: lease.leaseId,
        token: lease.token,
        scopeId: f.scopeId,
        expectedEpoch: lifecycleEpoch,
        correlationId: operationId,
        kind: 'stage-approval',
        floor: 'advisory',
        title: 'Again',
        body: 'The commit changed.',
        options: [{ id: 'approve', label: 'Approve' }]
      })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60 * 60_000 })
    try {
      await expect(ask('follow-up')).resolves.toMatchObject({ status: 'filed' })
      const other = await f.provider.acquire(projectKey, 'quirky.other', {
        mode: 'attach',
        operationId: 'other',
        scopeId: f.scopeId,
        expectedEpoch: lifecycleEpoch,
        expectedMembershipRevision: membershipRevision
      })
      expect(other.status).toBe('acquired')

      await expect(ask('after-other')).resolves.toMatchObject({ code: 'scope_inactive' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('repeated commands and late launches', () => {
  it('returns the replacement when a switch is delivered twice', async () => {
    const f = await setup()
    await f.apply('implement')
    const first = await f.switchTo('implement')
    await expect(f.switchTo('implement')).resolves.toEqual(first)
    expect(f.reports.filter((kind) => kind === 'pipeline-stopped')).toHaveLength(1)
  })

  it.each(['advance', 'stop'])(
    'does not let a slow duplicate apply undo a later %s',
    async (change) => {
      const f = await setup()
      const held = f.hold('readState')
      const slow = f.apply('implement')
      await held.entered.promise
      const run = await f.apply('implement')
      await (change === 'stop'
        ? f.engine.stopRun(projectKey, run.runId)
        : f.advance(run.runId, 'implement'))
      const before = f.readRun(run.runId)
      held.resume.resolve()
      await expect(slow).resolves.toEqual(before)
      expect(f.readRun(run.runId)).toEqual(before)
    }
  )

  it('launches nothing for a stage that passed while the launch read the scope', async () => {
    const f = await setup()
    const run = await f.apply('implement')
    const held = f.hold('scope.get')
    const launch = f.engine.launchStageWorker(projectKey, {
      runId: run.runId,
      stageId: 'implement',
      memberKey: f.workstream().members[0]!.memberKey,
      role: 'work',
      operationId: 'launch',
      enabledAgents: [{ agent: 'claude', defaultModel: null, isStructuredNativeChat: true }]
    })
    await held.entered.promise
    await f.advance(run.runId, 'implement')
    held.resume.resolve()
    // a scope.startWorker request would fail this fixture with "Unexpected request"
    await expect(launch).rejects.toThrow('stale_run_revision')
  })

  it('refuses a verdict whose round moved while it read the workspace', async () => {
    const f = await setup()
    const run = await f.apply('review')
    const verdict = (status: 'pass' | 'fail') =>
      f.engine.recordReviewerVerdict(projectKey, {
        runId: run.runId,
        stageId: 'review',
        bySessionId: 'reviewer',
        status,
        summary: 'reviewed',
        findingKeys: status === 'fail' ? ['same-finding'] : []
      })
    await verdict('fail')
    await verdict('fail')
    const held = f.hold('readState')
    const late = verdict('pass')
    await held.entered.promise
    await f.answer('more-rounds')
    await f.sync()
    held.resume.resolve()
    await expect(late).rejects.toThrow('review_round_changed')
    expect(f.stage(run.runId, 'review').verdicts.map((v) => v.round)).toEqual([0, 0])
  })
})
