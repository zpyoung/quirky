import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { requestSchema } from '../../src/shared/plugins/plugin-workflows'
import { WorkstreamCoordination } from '../../plugins/workstreams/src/domain/workstream-coordination'
import { WorkstreamDecisions } from '../../plugins/workstreams/src/domain/workstream-decisions'
import { WorkstreamLifecycle } from '../../plugins/workstreams/src/domain/workstream-lifecycle'
import {
  WorkstreamsScopeProvider,
  type ScopeProviderPorts
} from '../../plugins/workstreams/src/providers/scope-provider'
import { WorkstreamsDb } from '../../plugins/workstreams/src/store/workstreams-db'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import plugin from '../../plugins/pipelines/src/worker'

const manifest = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      provides: z.array(z.object({ handler: z.string() })),
      liveResources: z.array(z.object({ handler: z.string() }))
    })
  })
  .parse(
    JSON.parse(
      readFileSync(new URL('../../plugins/pipelines/quirky-plugin.json', import.meta.url), 'utf8')
    )
  )
const commands = [
  ...manifest.contributes.commands.map((command) => command.id),
  ...manifest.contributes.provides.map((provider) => provider.handler),
  ...manifest.contributes.liveResources.map((resource) => resource.handler)
]
const projectKey = 'project:workday-digest-service'
const goal =
  'Let me write one goal for the week on the week page (workday-digest-web), and show it at the top of every day until that week ends. The digest service (workday-digest-service) stores it. Run the Feature pipeline on this. Merge both when the mac checks are green and another agent has reviewed them, service first, then restart my digest.'
const cleanups: (() => void)[] = []

afterEach(() => {
  plugin.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.useRealTimers()
})

async function setup(ports: ScopeProviderPorts = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'pipeline-scope-events-'))
  const db = new WorkstreamsDb(':memory:')
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const lifecycle = new WorkstreamLifecycle(db, {})
  const coordination = new WorkstreamCoordination(db, {})
  const approvals = new Set<string>()
  const submit = vi.fn<Context['ownerApprovals']['submit']>(async (input) => {
    approvals.add(input.correlationId)
    return {
      status: 'pending',
      approvalId: `approval:${input.correlationId}`,
      correlationId: input.correlationId
    }
  })
  const withdraw = vi.fn<Context['ownerApprovals']['withdraw']>(async (input) => ({
    withdrawn: approvals.delete(input.correlationId)
  }))
  const ownerApprovals: Context['ownerApprovals'] = {
    submit,
    withdraw,
    changes: async () => ({ items: [], cursor: null })
  }
  const decisions = new WorkstreamDecisions(db, { ownerApprovals })
  const provider = new WorkstreamsScopeProvider(db, lifecycle, coordination, decisions, ports)
  const send = vi.fn<Context['requests']['send']>(async (request) => {
    const { name, input, projectKey: key } = requestSchema.parse(request)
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
      case 'scope.report':
        result = provider.report(key, input)
        break
      case 'scope.release':
        result = await provider.release(key, input)
        break
      case 'scope.requestDecision':
        result = await provider.requestDecision(key, input)
        break
      case 'scope.startWorker':
        result = await provider.startWorker(key, input)
        break
      default:
        throw new Error(`Unexpected request: ${name}`)
    }
    return { available: true, result: z.record(z.string(), z.unknown()).parse(result) }
  })
  const checkpoint = vi.fn<Context['jobs']['checkpoint']>()
  const readState = vi.fn<Context['executionSnapshots']['readState']>(async () => ({
    state: 'folder',
    activeSessions: 0
  }))
  const run = vi.fn<Context['executionSnapshots']['run']>()
  // SAFETY: the worker commands exercised here use only these supplied host capabilities.
  const context = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
    profile: { directory: async () => ({ path: directory, generation: 'current' }) },
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        detached: [],
        projects: [{ id: 'workday-digest-service', displayName: 'Service', sourceRepoIds: [] }],
        folders: [],
        repos: [],
        groups: [],
        worktrees: [
          {
            id: 'wrk5-7-save-chat-markdown',
            repoId: 'workday-digest-service',
            projectId: 'workday-digest-service'
          }
        ]
      })
    },
    requests: { send },
    jobs: { checkpoint },
    executionSnapshots: { readState, run }
  } as unknown as Context
  const invoke = await preparePlugin(plugin, commands)
  const call = (name: string, input: Record<string, unknown>) =>
    invoke('tools.dispatch', context, { method: 'call', projectKey, name, input })
  const created = await lifecycle.create({
    operationId: 'goal-for-the-week',
    projectKey,
    name: 'Goal for the week',
    goal,
    liaisonEnabled: false,
    launchOrchestrator: false
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const scopeId = created.workstream.id
  const apply = async (pipelineId = 'feature', operationId = 'apply-feature') => {
    const result = await call('runs_apply', { scopeId, pipelineId, operationId })
    return z.object({ value: z.object({ runId: z.string() }) }).parse(result).value.runId
  }
  const readRun = (runId: string) => {
    const store = new PipelinesDb(directory)
    try {
      const run = new PipelineRunStore(store).getRun(projectKey, runId)
      if (!run) {
        throw new Error('Missing run')
      }
      return run
    } finally {
      store.close()
    }
  }
  const tick = () =>
    invoke('job.tick', context, { lease: { jobId: 'pipelines.tick', token: 'test-lease' } })
  return {
    db,
    lifecycle,
    readState,
    run,
    directory,
    call,
    apply,
    tick,
    readRun,
    scopeId,
    decisions,
    approvals,
    checkpoint,
    send,
    withdraw,
    submit,
    context,
    invoke,
    provider
  }
}

it('records one Discovery approval from Needs you in the Feature run, even after repeated advances and a worker restart', async () => {
  const f = await setup()
  const runId = await f.apply()
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(await f.call('stage_advance', { runId, stageId: 'discovery' })).toMatchObject({
      value: { outcome: 'needs-approval' }
    })
  }
  const waiting = f.db.getWorkstream(projectKey, f.scopeId)!
  expect(waiting.decisions).toHaveLength(1)
  const decision = waiting.decisions[0]!
  expect(decision.question).toMatch(
    /^Goal for the week: Discovery is waiting for your approval\n\n/
  )
  expect(decision.question).toContain('\nSend back keeps it in Discovery.')
  expect(f.approvals.size).toBe(1)
  expect(
    await f.decisions.settleDecision({
      projectKey,
      workstreamId: f.scopeId,
      decisionId: decision.id,
      optionId: 'approve',
      actor: 'owner',
      role: 'owner'
    })
  ).toMatchObject({ ok: true })
  expect(f.readRun(runId).currentStageId).toBe('discovery')
  expect(f.approvals.size).toBe(0)
  await f.tick()
  expect(f.readRun(runId)).toMatchObject({
    currentStageId: 'tech-spec',
    stages: {
      discovery: {
        status: 'passed',
        passedBy: 'approved',
        decisions: [{ decisionId: decision.id, state: 'settled', optionId: 'approve' }]
      }
    }
  })
  expect(await f.call('stage_advance', { runId, stageId: 'discovery' })).toMatchObject({
    value: { outcome: 'stale-discarded' }
  })
  const revision = f.readRun(runId).revision
  plugin.dispose?.()
  const restarted = await preparePlugin(plugin, commands)
  const sentBeforeRestart = f.send.mock.calls.length
  await restarted('job.tick', f.context, {
    lease: { jobId: 'pipelines.tick', token: 'next-lease' }
  })
  expect(f.readRun(runId).revision).toBe(revision)
  const changesIndex = f.send.mock.calls.findIndex(
    ([request], index) => index >= sentBeforeRestart && request.name === 'scope.changes'
  )
  expect(changesIndex).not.toBe(-1)
  expect(f.checkpoint.mock.invocationCallOrder.at(-1)).toBeLessThan(
    f.send.mock.invocationCallOrder[changesIndex]!
  )
})

it.each(['tool', 'panel'] as const)(
  'stops a run through the %s without leaving Discovery in Needs you or Workstream progress',
  async (surface) => {
    const f = await setup()
    const runId = await f.apply()
    await f.call('stage_advance', { runId, stageId: 'discovery' })
    const unrelated = await f.decisions.requestDecision({
      operationId: 'unrelated-question',
      projectKey,
      workstreamId: f.scopeId,
      question: 'Hold; do not build until the pipeline works',
      requestedBy: 'coordinator'
    })
    expect(unrelated.ok).toBe(true)
    await (surface === 'tool'
      ? f.call('runs_stop', { runId })
      : f.invoke('panel.action', f.context, {
          projectKey,
          action: 'run.stop',
          payload: { runId }
        }))
    const workstream = f.db.getWorkstream(projectKey, f.scopeId)!
    expect(workstream.status).toBe('active')
    expect(
      workstream.decisions.find((decision) => decision.requestedBy === 'quirky.pipelines')
    ).toMatchObject({
      state: 'settled',
      answeredBy: 'system',
      answerOptionId: null
    })
    expect(workstream.decisions.filter((decision) => decision.state !== 'settled')).toEqual([
      expect.objectContaining({ question: 'Hold; do not build until the pipeline works' })
    ])
    expect(f.approvals.size).toBe(1)
    expect(f.readRun(runId)).toMatchObject({
      status: 'stopped',
      stages: { discovery: { decisions: [{ state: 'withdrawn' }] } }
    })
    await f.tick()
    expect(f.readRun(runId).status).toBe('stopped')
  }
)

it('completes Blank after one approval and refuses a second apply after an hour instead of duplicating the live run', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const f = await setup()
  await f.call('definitions_create', { id: 'blank', starter: 'blank' })
  const runId = await f.apply('blank', 'apply-blank')
  vi.setSystemTime(Date.now() + 61 * 60_000)
  await expect(f.apply('blank', 'apply-again')).rejects.toThrow('pipeline_already_active')
  expect(await f.apply('blank', 'apply-blank')).toBe(runId)
  await f.call('runs_stop', { runId })
  const next = await f.apply('blank', 'apply-after-stop')
  await f.call('stage_advance', { runId: next, stageId: 'work' })
  const decision = f.db
    .getWorkstream(projectKey, f.scopeId)!
    .decisions.find((entry) => entry.state !== 'settled')!
  await f.decisions.settleDecision({
    projectKey,
    workstreamId: f.scopeId,
    decisionId: decision.id,
    optionId: 'approve',
    actor: 'paired-device',
    role: 'owner'
  })
  await f.tick()
  expect(f.readRun(next)).toMatchObject({ status: 'completed', currentStageId: null })
  expect(f.approvals.size).toBe(0)
})

it.each(['pending', 'legacy-untracked'])(
  "retries a stopped run's unanswered-card cleanup after restart with a %s cleanup receipt",
  async (receipt) => {
    const f = await setup()
    const runId = await f.apply()
    await f.call('stage_advance', { runId, stageId: 'discovery' })
    const send = f.send.getMockImplementation()!
    let failed = false
    f.send.mockImplementation(async (request) => {
      if (request.name === 'scope.release' && !failed) {
        failed = true
        throw new Error('Workstreams disconnected')
      }
      return send(request)
    })
    await f.call('runs_stop', { runId })
    expect(f.readRun(runId).status).toBe('stopped')
    expect(f.approvals.size).toBe(1)
    if (receipt === 'legacy-untracked') {
      const store = new PipelinesDb(f.directory)
      try {
        store.db.prepare("DELETE FROM effect_receipts WHERE kind = 'engine.finalize'").run()
      } finally {
        store.close()
      }
    }
    plugin.dispose?.()
    const restarted = await preparePlugin(plugin, commands)
    await restarted('job.tick', f.context, {
      lease: { jobId: 'pipelines.tick', token: 'next-lease' }
    })
    expect(f.approvals.size).toBe(0)
    expect(f.db.getWorkstream(projectKey, f.scopeId)?.decisions).toEqual([
      expect.objectContaining({ state: 'settled', answeredBy: 'system' })
    ])
  }
)

it('withdraws an approval created while its run is being stopped', async () => {
  const f = await setup()
  const runId = await f.apply()
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const submit = f.submit.getMockImplementation()!
  f.submit.mockImplementationOnce(async (input) => {
    const result = await submit(input)
    entered.resolve()
    await resume.promise
    return result
  })
  const advancing = f.call('stage_advance', { runId, stageId: 'discovery' })
  await entered.promise
  await f.call('runs_stop', { runId })
  resume.resolve()
  await expect(advancing).rejects.toThrow('decision_refused:scope_inactive')
  expect(f.approvals.size).toBe(0)
  expect(f.db.getWorkstream(projectKey, f.scopeId)?.decisions).toEqual([
    expect.objectContaining({ state: 'settled', answeredBy: 'system' })
  ])
  expect(f.readRun(runId).status).toBe('stopped')
})

it("does not let an old release withdraw a replacement run's decision after both leases have expired", async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const f = await setup()
  const first = await f.apply()
  const lease = f.readRun(first).lease!
  await f.call('runs_stop', { runId: first })
  const second = await f.apply('feature', 'replacement-feature')
  await f.call('stage_advance', { runId: second, stageId: 'discovery' })
  vi.setSystemTime(Date.now() + 61 * 60_000)
  expect(
    await f.provider.release(projectKey, {
      operationId: 'replayed-release',
      leaseId: lease.leaseId,
      token: lease.token,
      scopeId: f.scopeId,
      outcome: 'stopped'
    })
  ).toMatchObject({ status: 'already_released' })
  expect(f.approvals.size).toBe(1)
  expect(f.db.getWorkstream(projectKey, f.scopeId)?.decisions).toEqual([
    expect.objectContaining({ state: 'waiting-on-you' })
  ])
})

it('keeps a replacement restricted scope and its workspace claim when an expired old lease is released', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const f = await setup()
  const first = await f.provider.acquire(projectKey, 'quirky.pipelines', {
    mode: 'restricted-one-off',
    operationId: 'one-off-first',
    workspaceId: 'folder:weekly-goal',
    hostId: 'local',
    workspaceLabel: 'Goal for the week',
    goal,
    workerLimit: 1
  })
  if (first.status !== 'acquired') {
    throw new Error(first.reason)
  }
  vi.setSystemTime(Date.now() + 61 * 60_000)
  const replacement = await f.provider.acquire(projectKey, 'quirky.pipelines', {
    mode: 'attach',
    operationId: 'one-off-replacement',
    scopeId: first.snapshot.scopeId,
    expectedEpoch: first.snapshot.lifecycleEpoch,
    expectedMembershipRevision: first.snapshot.membershipRevision
  })
  if (replacement.status !== 'acquired') {
    throw new Error(replacement.reason)
  }
  vi.setSystemTime(Date.now() + 61 * 60_000)
  await f.provider.release(projectKey, {
    operationId: 'old-one-off-release',
    leaseId: first.lease.leaseId,
    token: first.lease.token,
    scopeId: first.snapshot.scopeId,
    outcome: 'stopped'
  })
  expect(f.db.getWorkstream(projectKey, first.snapshot.scopeId)?.status).toBe('active')
  expect(f.db.findActiveWorkspaceHolder('folder:weekly-goal')?.id).toBe(first.snapshot.scopeId)
  await f.provider.release(projectKey, {
    operationId: 'replacement-one-off-release',
    leaseId: replacement.lease.leaseId,
    token: replacement.lease.token,
    scopeId: replacement.snapshot.scopeId,
    outcome: 'stopped'
  })
  expect(f.db.getWorkstream(projectKey, first.snapshot.scopeId)?.status).toBe('archived')
  expect(f.db.findActiveWorkspaceHolder('folder:weekly-goal')).toBeNull()
})

// rounds 16 and 18: the avatar's Claude started a fresh one-off Feature run and saw "started", no session, no error.
it('puts an agent on Discovery with the request when the avatar starts a one-off Feature run', async () => {
  const launch = vi.fn<Context['sessions']['launch']>(async (input) => ({
    status: 'started',
    sessionId: 'sess-discovery',
    surface: 'terminal',
    agent: input.agent,
    model: null,
    startedAt: new Date().toISOString()
  }))
  // SAFETY: starting a stage worker uses only sessions.launch.
  const f = await setup({ sessions: { launch } as unknown as Context['sessions'] })
  const issueText = 'WRK5-7 Save a whole chat as a Markdown file\n\nIf I already have this, stop.'
  const started = z
    .object({
      value: z.object({ status: z.literal('started'), run: z.object({ runId: z.string() }) })
    })
    .parse(
      await f.call('one_off_start', {
        operationId: 'issue-wrk5-7-start',
        workspaceId: 'worktree:wrk5-7-save-chat-markdown',
        pipelineId: 'feature',
        goal: issueText
      })
    )
  const { runId } = started.value.run

  expect(launch).toHaveBeenCalledTimes(1)
  const request = launch.mock.calls[0]![0]
  expect(request).toMatchObject({
    projectKey,
    workspaceId: 'worktree:wrk5-7-save-chat-markdown',
    agent: 'claude',
    interactive: true
  })
  expect(request.prompt).toContain('If I already have this, stop.')
  expect(request.prompt).toContain('quirky plugin call quirky.pipelines stage_advance')
  expect(request.prompt).toContain(`"runId":"${runId}","stageId":"discovery"`)
  expect(f.readRun(runId).stages.discovery!.sessions).toMatchObject([
    { sessionId: 'sess-discovery', role: 'work', outcome: 'running' }
  ])
})

async function settleDiscovery(f: Awaited<ReturnType<typeof setup>>, runId: string) {
  await f.call('stage_advance', { runId, stageId: 'discovery' })
  const decision = f.db.getWorkstream(projectKey, f.scopeId)!.decisions[0]!
  await f.decisions.settleDecision({
    projectKey,
    workstreamId: f.scopeId,
    decisionId: decision.id,
    optionId: 'approve',
    actor: 'owner',
    role: 'owner'
  })
  return decision
}

// the coordinator looked 28 seconds after Approve, before the next job.tick, and wrote
// "The Feature pipeline does not register your Discovery approval ... still shows both pending"
it('shows Tech spec to a coordinator that reads the run right after the owner approves Discovery', async () => {
  const f = await setup()
  const runId = await f.apply()
  await settleDiscovery(f, runId)
  expect(await f.call('runs_get', { runId })).toMatchObject({
    value: {
      run: { currentStageId: 'tech-spec' },
      stages: expect.arrayContaining([
        expect.objectContaining({
          stageId: 'discovery',
          status: 'passed',
          decisions: [expect.objectContaining({ state: 'settled' })]
        })
      ])
    }
  })
})

it.each(['tool', 'panel'] as const)(
  'moves past Discovery when the %s advances it right after the owner approves, without a second card',
  async (surface) => {
    const f = await setup()
    const runId = await f.apply()
    await settleDiscovery(f, runId)
    const advanced = await (surface === 'tool'
      ? f
          .call('stage_advance', { runId, stageId: 'discovery' })
          .then((result) => z.object({ value: z.unknown() }).parse(result).value)
      : f.invoke('panel.action', f.context, {
          projectKey,
          action: 'run.advance',
          payload: { runId, stageId: 'discovery' }
        }))
    expect(advanced).toMatchObject({
      outcome: 'stale-discarded',
      run: { currentStageId: 'tech-spec' }
    })
    expect(f.readRun(runId).currentStageId).toBe('tech-spec')
    expect(f.db.getWorkstream(projectKey, f.scopeId)!.decisions).toHaveLength(1)
    expect(f.approvals.size).toBe(0)
  }
)

it('still answers runs_get from the saved run when the Workstreams feed fails', async () => {
  const f = await setup()
  const runId = await f.apply()
  await settleDiscovery(f, runId)
  const send = f.send.getMockImplementation()!
  f.send.mockImplementation(async (request) => {
    if (request.name === 'scope.changes') {
      throw new Error('Workstreams disconnected')
    }
    return send(request)
  })
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  cleanups.push(() => logged.mockRestore())
  expect(await f.call('runs_get', { runId })).toMatchObject({
    value: { run: { runId, currentStageId: 'discovery' } }
  })
  expect(logged).toHaveBeenCalled()
})

async function reachTechSpec(f: Awaited<ReturnType<typeof setup>>, headOid: () => string) {
  const attached = f.lifecycle.attachMember({
    projectKey,
    workstreamId: f.scopeId,
    expectedRevision: f.db.getWorkstream(projectKey, f.scopeId)!.revision,
    workspaceId: 'worktree:wrk5-7-save-chat-markdown',
    hostId: 'local',
    label: 'wrk5-7-save-chat-markdown',
    isFolder: false,
    repoId: 'workday-digest-service'
  })
  expect(attached.ok).toBe(true)
  f.readState.mockImplementation(async () => ({
    state: 'git',
    headOid: headOid(),
    dirty: false,
    dirtyPaths: [],
    branch: 'wrk5-7-save-chat-markdown',
    activeSessions: 1
  }))
  const runId = await f.apply()
  await f.call('stage_advance', { runId, stageId: 'discovery' })
  const discovery = f.db.getWorkstream(projectKey, f.scopeId)!.decisions[0]!
  await f.decisions.settleDecision({
    projectKey,
    workstreamId: f.scopeId,
    decisionId: discovery.id,
    optionId: 'approve',
    actor: 'owner',
    role: 'owner'
  })
  await f.tick()
  expect(f.readRun(runId).currentStageId).toBe('tech-spec')
  return runId
}

it("counts a separate reviewer's pass on Tech spec so the Feature run moves on to Implement", async () => {
  const f = await setup()
  let headOid = 'a'.repeat(40)
  const runId = await reachTechSpec(f, () => headOid)

  // the coordinator's first hand-over, before anyone could record a verdict.
  expect(await f.call('stage_advance', { runId, stageId: 'tech-spec' })).toMatchObject({
    value: { outcome: 'failed' }
  })
  expect(f.readRun(runId).stages['tech-spec']!.gateResults.at(-1)?.reason).toBe('missing_verdict')

  const tools = z
    .object({ tools: z.array(z.object({ name: z.string() })) })
    .parse(await f.invoke('tools.dispatch', f.context, { method: 'list', projectKey }))
  expect(tools.tools.map((tool) => tool.name)).toContain('stage_verdict')
  const summary =
    'Tech spec is written and a separate Claude reviewed it: PASS (review-tech-spec.md), minor fixes applied.'
  expect(
    await f.call('stage_verdict', { runId, stageId: 'tech-spec', status: 'pass', summary })
  ).toMatchObject({ value: { roundEnded: false } })

  headOid = 'b'.repeat(40)
  expect(await f.call('stage_advance', { runId, stageId: 'tech-spec' })).toMatchObject({
    value: { outcome: 'failed' }
  })
  expect(f.readRun(runId).stages['tech-spec']!.gateResults.at(-1)?.reason).toBe(
    'head_changed_since_review'
  )
  await f.call('stage_verdict', { runId, stageId: 'tech-spec', status: 'pass', summary })

  expect(await f.call('stage_advance', { runId, stageId: 'tech-spec' })).toMatchObject({
    value: { outcome: 'needs-approval' }
  })
  const passed = f
    .readRun(runId)
    .stages['tech-spec']!.gateResults.findLast(
      (result) => result.reason === 'reviewer_independence_unavailable'
    )
  expect(passed?.diagnostic).toBe(
    `Reviewer passed (independence not checked: Quirky did not check that the reviewer is a different agent): ${summary}`
  )
  const handoff = f.db
    .getWorkstream(projectKey, f.scopeId)!
    .decisions.find((decision) => decision.state !== 'settled')!
  expect(handoff.question).toMatch(
    /^Goal for the week: Tech spec is done and waiting for your approval to hand off/
  )
  await f.decisions.settleDecision({
    projectKey,
    workstreamId: f.scopeId,
    decisionId: handoff.id,
    optionId: 'approve',
    actor: 'owner',
    role: 'owner'
  })
  await f.tick()
  expect(f.readRun(runId)).toMatchObject({
    currentStageId: 'implement',
    stages: { 'tech-spec': { status: 'passed', passedBy: 'approved' } }
  })
  await expect(
    f.call('stage_verdict', { runId, stageId: 'implement', status: 'pass', summary })
  ).rejects.toThrow('stage_has_no_reviewer_gate')
})

it("keeps Tech spec open with the reviewer's own reason when the reviewer fails it", async () => {
  const f = await setup()
  const runId = await reachTechSpec(f, () => 'a'.repeat(40))
  const summary =
    'FAIL: tech.md never says where the week goal is stored or when it stops showing after the week ends.'
  expect(
    await f.call('stage_verdict', {
      runId,
      stageId: 'tech-spec',
      status: 'fail',
      summary,
      findings: ['goal-storage-unspecified']
    })
  ).toMatchObject({ value: { roundEnded: false, decisionId: null } })
  expect(await f.call('stage_advance', { runId, stageId: 'tech-spec' })).toMatchObject({
    value: { outcome: 'failed' }
  })
  const run = f.readRun(runId)
  expect(run.currentStageId).toBe('tech-spec')
  expect(run.stages['tech-spec']!.gateResults.at(-1)).toMatchObject({
    reason: 'reviewer_rejected',
    diagnostic: summary
  })
})

async function startOneOffFeature() {
  let launched = 0
  const launch = vi.fn<Context['sessions']['launch']>(async (input) => ({
    status: 'started',
    sessionId: `sess-${++launched}`,
    surface: input.interactive ? 'terminal' : 'chat',
    agent: input.agent,
    model: null,
    startedAt: new Date().toISOString()
  }))
  const stop = vi.fn<Context['sessions']['stop']>(async () => ({ status: 'stopped' }))
  // SAFETY: one-off stage workers use only sessions.launch and sessions.stop.
  const f = await setup({ sessions: { launch, stop } as unknown as Context['sessions'] })
  f.readState.mockImplementation(async () => ({
    state: 'git',
    headOid: 'c'.repeat(40),
    dirty: false,
    dirtyPaths: [],
    branch: 'wrk5-7-save-chat-markdown',
    activeSessions: 1
  }))
  const started = z
    .object({
      value: z.object({ status: z.literal('started'), run: z.object({ runId: z.string() }) })
    })
    .parse(
      await f.call('one_off_start', {
        operationId: 'readme-test-command',
        workspaceId: 'worktree:wrk5-7-save-chat-markdown',
        pipelineId: 'feature',
        goal: 'Workday digest README test command'
      })
    )
  const { runId } = started.value.run
  const scopeId = f.readRun(runId).scopeId
  const settle = async (decisionId: string, optionId = 'approve', text?: string) => {
    await f.decisions.settleDecision({
      projectKey,
      workstreamId: scopeId,
      decisionId,
      optionId,
      text,
      actor: 'owner',
      role: 'owner'
    })
  }
  const pending = () =>
    f.db.getWorkstream(projectKey, scopeId)!.decisions.find((d) => d.state !== 'settled')!
  return { f, runId, scopeId, launch, stop, settle, pending }
}

// round 32, the digest README one-off run: "I approved Discovery and it looks like nobody is on it."
// its one worker slot was still held by the Discovery Claude, and tech.md was never committed.
it('puts the next agent on each stage of a one-off Feature run after Discovery is approved, through Tech spec', async () => {
  const { f, runId, scopeId, launch, stop, settle, pending } = await startOneOffFeature()
  expect(launch).toHaveBeenCalledTimes(1)
  expect(launch.mock.calls[0]![0].prompt).toContain(
    'commit logic.md before you hand the stage over'
  )

  await f.call('stage_advance', { runId, stageId: 'discovery' })
  await settle(pending().id)
  await f.tick()
  expect(launch).toHaveBeenCalledTimes(2)
  const writer = launch.mock.calls[1]![0]
  expect(writer.prompt).toContain('Write tech.md from logic.md')
  expect(writer.prompt).toContain('commit tech.md before you hand the stage over')
  expect(writer.prompt).toContain(`"runId":"${runId}","stageId":"tech-spec"`)
  expect(stop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess-1' }))
  expect(f.readRun(runId).stages['tech-spec']!.sessions).toMatchObject([
    { sessionId: 'sess-2', role: 'work' }
  ])
  await f.tick()
  expect(launch).toHaveBeenCalledTimes(2)

  expect(await f.call('stage_advance', { runId, stageId: 'tech-spec' })).toMatchObject({
    value: { outcome: 'failed' }
  })
  expect(launch).toHaveBeenCalledTimes(2)
  await f.tick()
  expect(launch).toHaveBeenCalledTimes(3)
  const reviewer = launch.mock.calls[2]![0]
  expect(reviewer.prompt).toContain('You are the reviewer')
  expect(reviewer.prompt).toContain('Change no files')
  expect(reviewer.prompt).toContain('stage_verdict')
  expect(reviewer.prompt).not.toContain('commit tech.md')
  expect(stop).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess-2' }))
  await f.tick()
  expect(launch).toHaveBeenCalledTimes(3)

  await f.call('stage_verdict', {
    runId,
    stageId: 'tech-spec',
    status: 'pass',
    summary: 'tech.md adds one README sentence under "Check a change" and nothing else.'
  })
  expect(await f.call('stage_advance', { runId, stageId: 'tech-spec' })).toMatchObject({
    value: { outcome: 'needs-approval' }
  })
  await f.tick()
  expect(launch).toHaveBeenCalledTimes(3)
  await settle(pending().id)
  await f.tick()
  expect(f.readRun(runId).currentStageId).toBe('implement')
  expect(launch).toHaveBeenCalledTimes(4)
  expect(launch.mock.calls[3]![0].prompt).toContain('Implement the approved tech spec')
  const workers = f.db
    .getWorkstream(projectKey, scopeId)!
    .sessions.filter((session) => session.role === 'worker' && !session.stoppedAt)
  expect(workers.map((session) => session.sessionId)).toEqual(['sess-4'])
})

it.each(['tool', 'panel'] as const)(
  'runs the reproduction test declared through the %s and says how Reproduce was completed',
  async (surface) => {
    const f = await setup()
    const head = 'a'.repeat(40)
    const attached = f.lifecycle.attachMember({
      projectKey,
      workstreamId: f.scopeId,
      expectedRevision: f.db.getWorkstream(projectKey, f.scopeId)!.revision,
      workspaceId: 'worktree:wrk5-7-save-chat-markdown',
      hostId: 'local',
      label: 'wrk5-7-save-chat-markdown',
      isFolder: false,
      repoId: 'workday-digest-service'
    })
    expect(attached.ok).toBe(true)
    f.readState.mockResolvedValue({
      state: 'git',
      headOid: head,
      dirty: false,
      dirtyPaths: [],
      branch: 'wrk5-7-save-chat-markdown',
      activeSessions: 1
    })
    const contents = 'expect(goal).toBeNull()'
    f.run.mockImplementation(async ({ env }) => ({
      status: 'completed',
      exitCode: env?.TEST_FILE ? 0 : 1,
      timedOut: false,
      stdout: env?.TEST_FILE ? gzipSync(contents).toString('base64') : '',
      stderr: '',
      headBefore: head,
      headAfter: head,
      sourceChanged: false,
      durationMs: 1
    }))
    const runId = await f.apply('bug-fix', 'apply-bug-fix')
    const input = {
      runId,
      stageId: 'reproduce',
      testCommand: 'pnpm test week-goal',
      testFile: 'src/week-goal.test.ts'
    }
    const advanced =
      surface === 'tool'
        ? z.object({ value: z.unknown() }).parse(await f.call('stage_advance', input)).value
        : await f.invoke('panel.action', f.context, {
            projectKey,
            action: 'run.advance',
            payload: input
          })
    expect(advanced).toMatchObject({ outcome: 'passed' })
    expect(f.readRun(runId).stages.fix!.lockedTest).toMatchObject({
      contents
    })

    const completed = {
      stages: expect.arrayContaining([
        expect.objectContaining({ stageId: 'reproduce', completion: { kind: 'verified' } })
      ])
    }
    expect(await f.call('runs_get', { runId })).toMatchObject({ value: completed })
    expect(
      await f.invoke('panel.read', f.context, { view: 'run-detail', projectKey, runId })
    ).toMatchObject(completed)
  }
)

/** Stops four runs whose releases all fail, leaving each to the tick. Oldest first. */
async function fourUnreleasedRuns() {
  const f = await setup()
  await f.call('definitions_create', { id: 'blank', starter: 'blank' })
  const runIds = [await f.apply('blank', 'apply-0')]
  const scopeIds = [f.scopeId]
  for (const index of [1, 2, 3]) {
    const other = await f.lifecycle.create({
      operationId: `goal-${index}`,
      projectKey,
      name: `Goal ${index}`,
      goal,
      liaisonEnabled: false,
      launchOrchestrator: false
    })
    if (other.status !== 'created') {
      throw new Error(other.reason)
    }
    await f.call('runs_apply', {
      scopeId: other.workstream.id,
      pipelineId: 'blank',
      operationId: `apply-${index}`
    })
    scopeIds.push(other.workstream.id)
  }
  const { value } = z
    .object({ value: z.object({ runs: z.array(z.object({ runId: z.string() })) }) })
    .parse(await f.call('runs_list', {}))
  runIds.push(...value.runs.map((run) => run.runId).filter((id) => id !== runIds[0]))
  const send = f.send.getMockImplementation()!
  f.send.mockImplementation(async (request) => {
    if (request.name === 'scope.release') {
      throw new Error('Workstreams disconnected')
    }
    return send(request)
  })
  for (const runId of runIds) {
    await f.call('runs_stop', { runId })
  }
  f.send.mockImplementation(send)
  return { f, send, scopeIds }
}

const releaseInput = z.object({ scopeId: z.string() })

it('reaches every unreleased run over two ticks while the oldest releases never answer', async () => {
  const { f, send, scopeIds } = await fourUnreleasedRuns()
  const hung = new Set<string>()
  const released: string[] = []
  f.send.mockImplementation(async (request) => {
    if (request.name !== 'scope.release') {
      return send(request)
    }
    const { scopeId } = releaseInput.parse(requestSchema.parse(request).input)
    // the first three asked for never answer: more than one tick has time for.
    if (hung.has(scopeId) || (hung.size < 3 && released.length === 0)) {
      hung.add(scopeId)
      return new Promise<never>(() => {})
    }
    released.push(scopeId)
    return send(request)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.now() })

  for (let tick = 0; tick < 2; tick += 1) {
    const ticking = f.tick()
    await vi.advanceTimersByTimeAsync(20_000)
    await ticking
  }

  expect(released).toEqual(scopeIds.filter((scopeId) => !hung.has(scopeId)))
  expect(released).toHaveLength(1)
})

it('asks for the release of a run whose report is slow', async () => {
  const { f, send, scopeIds } = await fourUnreleasedRuns()
  const released = new Set<string>()
  f.send.mockImplementation(async (request) => {
    const { name, input } = requestSchema.parse(request)
    if (name === 'scope.report') {
      return new Promise<never>(() => {})
    }
    if (name === 'scope.release') {
      released.add(releaseInput.parse(input).scopeId)
    }
    return send(request)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.now() })

  const ticking = f.tick()
  await vi.advanceTimersByTimeAsync(20_000)
  await ticking

  expect([...released].sort()).toEqual([...scopeIds].sort())
})

it("revises a one-off's Tech spec with the reviewer's findings, then with what the owner wrote on Send back", async () => {
  const { f, runId, launch, settle, pending } = await startOneOffFeature()
  const advance = () => f.call('stage_advance', { runId, stageId: 'tech-spec' })
  const nextBrief = async () => {
    const before = launch.mock.calls.length
    await f.tick()
    await f.tick()
    expect(launch).toHaveBeenCalledTimes(before + 1)
    return launch.mock.calls[before]![0].prompt
  }
  await f.call('stage_advance', { runId, stageId: 'discovery' })
  await settle(pending().id)
  await nextBrief()
  await advance()
  expect(await nextBrief()).toContain('You are the reviewer')

  const summary = 'tech.md never says where the test command goes in the README.'
  await f.call('stage_verdict', {
    runId,
    stageId: 'tech-spec',
    status: 'fail',
    summary,
    findings: ['readme-section-unspecified']
  })
  expect(await advance()).toMatchObject({ value: { outcome: 'failed' } })
  const revision = await nextBrief()
  expect(revision).toContain(summary)
  expect(revision).toContain('readme-section-unspecified')
  expect(revision).toContain('commit tech.md before you hand the stage over')
  expect(revision).not.toContain('You are the reviewer')

  // the old fail must not judge the revised work, and the hand-overs must not use up the attempts.
  await advance()
  expect(f.readRun(runId).stages['tech-spec']!.gateResults.at(-1)?.reason).toBe('missing_verdict')
  expect(pending()).toBeUndefined()

  for (const reply of ['Put it under "Check a change".', 'Name the exact pnpm script.']) {
    expect(await nextBrief()).toContain('You are the reviewer')
    await f.call('stage_verdict', {
      runId,
      stageId: 'tech-spec',
      status: 'pass',
      summary: 'tech.md names the README section.'
    })
    expect(await advance()).toMatchObject({ value: { outcome: 'needs-approval' } })
    await settle(pending().id, 'send-back', reply)
    const sentBack = await nextBrief()
    expect(sentBack).toContain(reply)
    expect(sentBack).not.toContain('You are the reviewer')
    expect(sentBack).not.toContain(summary)
    await advance()
  }
})
