import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { summarizeRecoveryObservations } from '../../../config/scripts/summarize-recovery-observations.mjs'
import { decisionCorrelationId } from '../../../plugins/workstreams/src/domain/workstream-decision-dispatch'
import {
  changeDefinition,
  createTwoStagePipeline,
  fileIssue,
  issues,
  pendingIssueStarts,
  plan,
  publishRow,
  qualificationBuild,
  readIssue,
  reviewed,
  reviewStart
} from './issue-pipeline-route'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  advanceStage,
  boundLaunch,
  callWorkstreams,
  createPipeline,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  onlyRun,
  onlyWorkstream,
  runBackgroundWork,
  WORK_TARGETS,
  type WorkTarget
} from './plugin-work-routes'
import { countQualification, countWork, readWorkstreams, writeAnswerCursor } from './work-counters'

const openHost = recoveryHosts()

const BOTH = [LOCAL_FOLDER, LOCAL_WORKTREE]

/** Calls `stage_verdict` as the stage's reviewer does. */
function recordVerdict(
  host: PluginRecoveryHost,
  target: WorkTarget,
  status: 'pass' | 'fail',
  summary: string
) {
  const { runId } = onlyRun(host, target.projectKey)
  const stageId = stageOf(host, target)
  return host.invoke(
    'pipelines',
    'tools.dispatch',
    {
      method: 'call',
      projectKey: target.projectKey,
      name: 'stage_verdict',
      input: {
        runId,
        stageId,
        launch: boundLaunch(host, target.projectKey, runId, stageId),
        status,
        summary,
        reviewedCommit: host.headOid
      }
    },
    target.caller
  )
}

const rolesOf = (host: PluginRecoveryHost, target: WorkTarget) =>
  Object.values(onlyRun(host, target.projectKey).stages).flatMap((stage) =>
    stage.sessions.map((session) => session.role)
  )

const lastPrompt = (host: PluginRecoveryHost) => [...host.agents.launchPrompts.values()].at(-1)

/** The card of the question asked last; a run with several stages has asked more than one. */
function newestCard(host: PluginRecoveryHost, projectKey: string): string {
  const decision = onlyWorkstream(host, projectKey).decisions.at(-1)!
  return host.questionCard(projectKey, decisionCorrelationId(decision))
}

const stageOf = (host: PluginRecoveryHost, target: WorkTarget) =>
  onlyRun(host, target.projectKey).currentStageId!

/** The stage's agent hands over, as it does when its work is done. */
function handOver(host: PluginRecoveryHost, target: WorkTarget, stageId = stageOf(host, target)) {
  return advanceStage(host, target, onlyRun(host, target.projectKey).runId, stageId)
}

async function answerCard(host: PluginRecoveryHost, target: WorkTarget): Promise<void> {
  await host.answer(newestCard(host, target.projectKey), 'approve')
  await runBackgroundWork(host)
}

const openSessions = (host: PluginRecoveryHost) =>
  [...host.agents.sessions.values()].filter((session) => session.open)

const sessionsByStage = (host: PluginRecoveryHost, target: WorkTarget) =>
  Object.values(onlyRun(host, target.projectKey).stages).map((stage) => stage.sessions.length)

function passCommandChecks(host: PluginRecoveryHost): () => number {
  let runs = 0
  host.intercepts.set('quirky.pipelines executionSnapshots.run', () => {
    runs += 1
    return {
      status: 'completed',
      exitCode: 0,
      timedOut: false,
      stdout: '',
      stderr: '',
      headBefore: host.headOid,
      headAfter: host.headOid,
      sourceChanged: false,
      durationMs: 1
    }
  })
  return () => runs
}

/** Approves a start whose first launch reply never arrives. */
async function startUnconfirmed(host: PluginRecoveryHost, approve: () => Promise<unknown>) {
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  expect(await approve()).toMatchObject({ status: 'uncertain', reason: 'agent_unconfirmed' })
  await lost
}

/** Stops offering version 2 of `runs.start`; the worker still registers its handler. */
function withdrawStartRoute(host: PluginRecoveryHost): void {
  host
    .plugin('pipelines')
    .manifest.contributes.provides!.find(
      (route) => route.name === 'runs.start' && route.version === 2
    )!.version = 3
  host.restart()
}

function stopRun(host: PluginRecoveryHost, target: WorkTarget) {
  return host.invoke('pipelines', 'panel.action', {
    projectKey: target.projectKey,
    action: 'oneOff.stop',
    payload: { runId: onlyRun(host, target.projectKey).runId }
  })
}

const NOTHING_STARTED = { runsCreated: 0, launchRequests: 0, sessionsStarted: 0 }

it.each(WORK_TARGETS)(
  'takes a picker start to one agent, one answer, one advancement and one verdict: $name',
  async (target) => {
    const { projectKey } = target
    const host = await openHost()
    const { filed, approve, prompt } = await reviewed(host, target)
    expect(await approve()).toMatchObject({ status: 'applied' })
    expect([...host.agents.launchPrompts.values()]).toEqual([expect.stringContaining(prompt)])
    await handOver(host, target)
    const from = target.caller.kind === 'paired-device' ? 'phone' : 'desktop'
    await host.answer(newestCard(host, projectKey), 'approve', from)
    await runBackgroundWork(host)
    await runBackgroundWork(host)

    const build = await qualificationBuild(host, target)
    const row = await publishRow(host, target, 'one stage, owner answer', filed.id, build)
    expect(row.counts).toMatchObject({
      runsCreated: 1,
      sessionsStarted: 1,
      sessionsBoundToRuns: 1,
      answersApplied: 1,
      stagesPassed: 1,
      verified: 0,
      approved: 1,
      checksRun: 0,
      deliveriesClaimed: 0
    })
    expect(row.startRoute).toBe('quirky.pipelines runs.start@2')
    expect(onlyRun(host, projectKey)).toMatchObject({ status: 'completed' })
    const shown = await readIssue(host, target, filed.id)
    expect(shown).toMatchObject({ status: 'in_progress' })
    expect(shown.linkedWork).toEqual([
      expect.objectContaining({ kind: 'external', provider: 'quirky.pipelines' })
    ])

    expect(Object.values(build.routes)).toEqual(Array(5).fill('available'))
    const published = summarizeRecoveryObservations(
      JSON.stringify(row),
      readFileSync('docs/reference/recovery-guarantees.md', 'utf8')
    )
    expect(published).toContain(build.plugins['quirky.issues']!.workerSha256)
    const fixtureText = [
      ...prompt.split('\n').filter((line) => line.length > 20),
      'Selection lost after reconnect',
      filed.uid,
      host.profile,
      ...host.agents.sessions.keys()
    ]
    for (const text of fixtureText) {
      expect(published).not.toContain(text)
    }

    // the control: the delivery count does move once the issue itself claims one
    const current = await issues(host, target, 'show', { id: filed.id })
    const { revision } = z
      .object({ value: z.object({ issue: z.object({ revision: z.number() }) }) })
      .parse(current).value.issue
    await host.invoke('issues', 'update', {
      target: { project: projectKey },
      id: filed.id,
      status: 'done',
      ifRevision: revision
    })
    const claimed = await readIssue(host, target, filed.id)
    expect(countQualification(host, projectKey, claimed)).toMatchObject({ deliveriesClaimed: 1 })
  }
)

it.each(BOTH)(
  'keeps an unconfirmed start reserved until its one agent is confirmed: $name',
  async (target) => {
    const host = await openHost()
    const { filed, approve } = await reviewed(host, target)
    await startUnconfirmed(host, approve)
    expect(await approve()).toMatchObject({ status: 'uncertain' })
    await runBackgroundWork(host)
    expect(await pendingIssueStarts(host, target)).toMatchObject([{ status: 'uncertain' }])
    expect(await plan(host, target, filed, { operationId: 'start-2' })).toMatchObject({
      ok: false,
      details: { reason: 'active_run' }
    })

    host.agents.deliverLaunchEvidence()
    await runBackgroundWork(host)
    expect(await approve()).toMatchObject({ status: 'applied' })
    expect(host.agents.sessions.size).toBe(1)
    expect(countWork(host, target.projectKey)).toMatchObject({ sessionsBoundToRuns: 1 })
    await publishRow(host, target, 'launch reply lost', filed.id)
  }
)

// Restart, two clients at once, 51 and 120 other answers and a full replay are each proven for a
// tool-started run in shared-wait-route.unit.test.ts; this shows a picker run takes the same route.
// The run is still active afterwards, so an answer applied twice would move it.
it.each(['approve', 'send-back'])(
  'applies one of two %s answers once across a restart and a replay of the feed',
  async (option) => {
    const target = LOCAL_WORKTREE
    const { projectKey } = target
    const host = await openHost()
    await createTwoStagePipeline(host, target, 'approval')
    const filed = await fileIssue(host, target)
    const { approve } = await reviewStart(host, target, filed)
    await approve()
    await handOver(host, target)
    const card = newestCard(host, projectKey)
    // a Send back without a comment leaves the stage to its own agent, so it would start nobody.
    const comment = option === 'send-back' ? 'Also fix the title.' : undefined

    const both = await Promise.allSettled([
      host.answer(card, option, 'phone', comment),
      host.answer(card, option, 'desktop', comment)
    ])
    expect(both.map((answer) => answer.status).sort()).toEqual(['fulfilled', 'rejected'])
    host.restart()
    await runBackgroundWork(host)
    const moved = onlyRun(host, projectKey)
    expect(moved).toMatchObject({ status: 'running' })
    writeAnswerCursor(host, projectKey, null)
    host.restart()
    await runBackgroundWork(host)

    expect(onlyRun(host, projectKey)).toEqual({ ...moved, duplicateSignals: 1 })
    expect(countQualification(host, projectKey)).toMatchObject({
      answersApplied: 1,
      stagesPassed: option === 'approve' ? 1 : 0
    })
    expect(host.agents.sessions.size).toBe(2)
    await publishRow(host, target, `${option} answered twice, then replayed`, filed.id)
  }
)

it.each(['desktop', 'phone'] as const)(
  'gives a stage sent back from the %s to a new agent with the owner’s words',
  async (from) => {
    const target = LOCAL_WORKTREE
    const { projectKey } = target
    const host = await openHost()
    const { approve } = await reviewed(host, target)
    await approve()
    await handOver(host, target)
    await host.answer(newestCard(host, projectKey), 'send-back', from, 'Also fix the title.')
    await runBackgroundWork(host)

    expect(rolesOf(host, target)).toEqual(['work', 'work'])
    expect(lastPrompt(host)).toContain(
      "The owner's latest answer about this stage:\nAlso fix the title."
    )
    expect(openSessions(host)).toHaveLength(1)
    await handOver(host, target)
    await answerCard(host, target)
    expect(onlyRun(host, projectKey)).toMatchObject({ status: 'completed' })
  }
)

const FINDING = 'The title is still wrong.'

/** A one-stage pipeline whose gate is a review, with or without check-then-fix rounds. */
async function reviewedStage(host: PluginRecoveryHost, target: WorkTarget, rounds: boolean) {
  await createPipeline(host, target.projectKey)
  changeDefinition(host, target, (definition) => {
    const work = definition.stages[0]!
    work.gate = { kind: 'reviewer' }
    if (rounds) {
      const side = { cast: null, skill: null, prompt: 'Review or fix the change.' }
      work.rounds = {
        mode: 'check-then-fix',
        max: 3,
        stopOnNoProgress: true,
        check: side,
        fix: side
      }
    }
  })
  const filed = await fileIssue(host, target)
  const { approve } = await reviewStart(host, target, filed)
  await approve()
  return filed
}

it.each([
  { rounds: false, roles: ['work', 'check', 'work', 'check'] },
  { rounds: true, roles: ['check', 'fix', 'check'] }
])(
  'fixes and reviews again without asking the owner when a review fails (rounds: $rounds)',
  async ({ rounds, roles }) => {
    const target = LOCAL_WORKTREE
    const { projectKey } = target
    const host = await openHost()
    const filed = await reviewedStage(host, target, rounds)
    if (!rounds) {
      await handOver(host, target)
      await runBackgroundWork(host)
    }
    await recordVerdict(host, target, 'fail', FINDING)
    await handOver(host, target)
    await runBackgroundWork(host)
    expect(host.ledger.snapshot()).toHaveLength(0)
    expect(lastPrompt(host)).toContain(FINDING)
    await handOver(host, target)
    await runBackgroundWork(host)
    await recordVerdict(host, target, 'pass', 'Fixed.')
    await handOver(host, target)

    expect(rolesOf(host, target)).toEqual(roles)
    expect(onlyRun(host, projectKey)).toMatchObject({ status: 'completed' })
    const row = await publishRow(host, target, `failed review, rounds: ${rounds}`, filed.id)
    expect(row.counts).toMatchObject({ reviewUnchecked: 1, deliveriesClaimed: 0 })
  }
)

it('starts the next stage’s one agent for an answer given after the lease expired', async () => {
  const target = LOCAL_WORKTREE
  const host = await openHost()
  await createTwoStagePipeline(host, target, 'approval')
  const filed = await fileIssue(host, target)
  const { approve } = await reviewStart(host, target, filed)
  await approve()
  await handOver(host, target)
  host.advance(3 * 60 * 60_000)
  await answerCard(host, target)

  expect(sessionsByStage(host, target)).toEqual([1, 1])
  expect(host.agents.sessions.size).toBe(2)
  await publishRow(host, target, 'answered after the lease expired', filed.id)
})

it('starts nothing after the run’s Workstream is closed', async () => {
  const target = LOCAL_WORKTREE
  const { projectKey } = target
  const host = await openHost()
  await createTwoStagePipeline(host, target, 'approval')
  const filed = await fileIssue(host, target)
  const { approve } = await reviewStart(host, target, filed)
  await approve()
  await handOver(host, target)
  const card = newestCard(host, projectKey)
  const { id } = onlyWorkstream(host, projectKey)
  // the run's lease has to lapse before a close
  host.advance(61 * 60_000)
  const preview = await callWorkstreams(host, projectKey, 'workstreams_close_preview', { id })
  const { previewId } = z
    .object({ value: z.object({ previewId: z.string() }) })
    .parse(preview).value
  await callWorkstreams(host, projectKey, 'workstreams_close_commit', {
    id,
    previewId,
    removeMemberKeys: []
  })
  expect(onlyWorkstream(host, projectKey).status).not.toBe('active')

  await runBackgroundWork(host)
  expect(onlyRun(host, projectKey)).toMatchObject({ status: 'stopped' })
  await expect(host.answer(card, 'approve')).rejects.toThrow('already ended')
  await expect(handOver(host, target, 'verify')).rejects.toThrow('pipeline_not_active')
  await runBackgroundWork(host)

  expect(host.agents.sessions.size).toBe(1)
  expect(countQualification(host, projectKey)).toMatchObject({ stagesPassed: 0 })
  await publishRow(host, target, 'Workstream closed, then answered', filed.id)
})

// A stop with no late evidence is covered by one-off-stop.unit.test.ts.
it.each(BOTH)(
  'stops the agent that finishes starting after its picker run was stopped: $name',
  async (target) => {
    const host = await openHost()
    const { approve } = await reviewed(host, target)
    const launching = host.boundaries.hold('agent.launchReplay performed')
    const approving = approve()
    await launching.reached
    await stopRun(host, target)
    launching.release()
    await approving
    await expect(handOver(host, target, 'work')).rejects.toThrow('pipeline_not_active')
    await runBackgroundWork(host)

    expect(host.agents.sessions.size).toBe(1)
    expect(openSessions(host)).toEqual([])
    expect(countQualification(host, target.projectKey)).toMatchObject({ stagesPassed: 0 })
  }
)

// An agent whose launch reply was lost stays open: the known gap in recovery-guarantees.md.
it.each(BOTH)(
  'starts and moves nothing more when an unconfirmed launch is reported after Stop: $name',
  async (target) => {
    const host = await openHost()
    const { approve } = await reviewed(host, target)
    await startUnconfirmed(host, approve)
    await stopRun(host, target)
    host.agents.deliverLaunchEvidence()
    await runBackgroundWork(host)
    expect(await approve()).toMatchObject({
      status: 'applied',
      reason: expect.stringContaining('stopped before its agent was confirmed')
    })
    await expect(handOver(host, target, 'work')).rejects.toThrow('pipeline_not_active')
    await runBackgroundWork(host)

    expect(host.agents.sessions.size).toBe(1)
    expect(countWork(host, target.projectKey)).toMatchObject({ sessionsBoundToRuns: 0 })
    expect(countQualification(host, target.projectKey)).toMatchObject({ stagesPassed: 0 })
  }
)

it.each(BOTH)('moves nothing for an answer or hand-over after Stop: $name', async (target) => {
  const host = await openHost()
  await createTwoStagePipeline(host, target, 'approval')
  const filed = await fileIssue(host, target)
  const { approve } = await reviewStart(host, target, filed)
  await approve()
  await handOver(host, target)
  const card = newestCard(host, target.projectKey)
  await stopRun(host, target)

  await expect(host.answer(card, 'approve', 'phone')).rejects.toThrow('already ended')
  await expect(handOver(host, target, 'verify')).rejects.toThrow('pipeline_not_active')
  await runBackgroundWork(host)

  expect(onlyRun(host, target.projectKey)).toMatchObject({ status: 'stopped' })
  expect(host.agents.sessions.size).toBe(1)
  expect(openSessions(host)).toEqual([])
  expect(countQualification(host, target.projectKey)).toMatchObject({ stagesPassed: 0 })
  await publishRow(host, target, 'stopped, then answered', filed.id)
})

it('holds delivery after the commit moves, and does not revive the old approval on return', async () => {
  const target = LOCAL_WORKTREE
  const { projectKey } = target
  const host = await openHost()
  const checks = passCommandChecks(host)
  await createTwoStagePipeline(host, target)
  changeDefinition(host, target, (definition) => {
    // the owner also approves the first stage's commit, and delivery passes by itself
    definition.stages[0]!.handoffApproval = true
    definition.stages[1]!.gate = {
      kind: 'evidence',
      check: 'tests-pass',
      command: 'pnpm test',
      timeoutSeconds: 600,
      attempts: 3
    }
  })
  const filed = await fileIssue(host, target)
  const { approve } = await reviewStart(host, target, filed)
  await approve()
  await handOver(host, target)
  const commitA = host.headOid
  await answerCard(host, target)
  expect(sessionsByStage(host, target)).toEqual([1, 1])

  host.headOid = 'b'.repeat(40)
  await handOver(host, target)
  expect(onlyWorkstream(host, projectKey).decisions.at(-1)!.question).toContain('aaaaaaaa')
  // sending it back leaves no card open and accepts nothing at B
  await host.answer(newestCard(host, projectKey), 'send-back')
  host.headOid = commitA
  await runBackgroundWork(host)
  await handOver(host, target)

  expect(onlyRun(host, projectKey)).toMatchObject({ status: 'running' })
  expect(host.ledger.snapshot()).toHaveLength(1)
  expect(onlyRun(host, projectKey).stages.deliver!.decisions.at(-1)).toMatchObject({
    state: 'pending',
    covers: ['verify']
  })
  await answerCard(host, target)
  expect(onlyRun(host, projectKey)).toMatchObject({ status: 'completed' })
  expect(checks()).toBe(3)
  expect(countQualification(host, projectKey)).toMatchObject({ deliveriesClaimed: 0 })
  await publishRow(host, target, 'commit moved, then moved back', filed.id)
})

it.each(BOTH)('runs one agent for each stage of a two-stage pipeline: $name', async (target) => {
  const { projectKey } = target
  const host = await openHost()
  const checks = passCommandChecks(host)
  await createTwoStagePipeline(host, target)
  const filed = await fileIssue(host, target)
  const { approve } = await reviewStart(host, target, filed)
  await approve()
  await handOver(host, target)
  const folder = target === LOCAL_FOLDER
  if (folder) {
    // a folder has no commit to check, so the owner stands in for the check
    expect(checks()).toBe(0)
    await answerCard(host, target)
  }
  await handOver(host, target, 'verify')
  await runBackgroundWork(host)
  await handOver(host, target, 'deliver')
  await handOver(host, target, 'deliver')
  await answerCard(host, target)
  await approve()
  await runBackgroundWork(host)

  expect(onlyRun(host, projectKey)).toMatchObject({ status: 'completed' })
  expect(sessionsByStage(host, target)).toEqual([1, 1])
  expect(host.agents.sessions.size).toBe(2)
  expect(countQualification(host, projectKey)).toMatchObject({
    stagesPassed: 2,
    verified: folder ? 0 : 1,
    approved: folder ? 2 : 1,
    checksRun: folder ? 0 : 1
  })
  // a check reports its pass once; an owner's approval reports none
  expect(
    onlyWorkstream(host, projectKey).activity.filter(
      (entry) => entry.payload?.kind === 'stage-passed'
    )
  ).toHaveLength(folder ? 0 : 1)
  await publishRow(host, target, 'two stages', filed.id)
  const read = await host.invoke('pipelines', 'panel.read', {
    projectKey,
    view: 'run-detail',
    runId: onlyRun(host, projectKey).runId
  })
  expect(read).toMatchObject({
    stages: [
      { completion: { kind: folder ? 'approved' : 'verified' } },
      { completion: { kind: 'approved' } }
    ]
  })
})

it.each(BOTH)(
  'refuses a plan when Pipelines has no version 2 start, and still offers a Workstream: $name',
  async (target) => {
    const { projectKey } = target
    const host = await openHost()
    await createPipeline(host, projectKey)
    const filed = await fileIssue(host, target)
    withdrawStartRoute(host)

    expect(await issues(host, target, 'start.options')).toMatchObject({
      value: { workstreams: null, pipelines: 'incompatible' }
    })
    expect(await plan(host, target, filed)).toMatchObject({
      ok: false,
      details: { reason: 'incompatible' }
    })
    expect(await pendingIssueStarts(host, target)).toEqual([])
    expect(countWork(host, projectKey)).toMatchObject(NOTHING_STARTED)
    await publishRow(host, target, 'no version 2 start', filed.id)
  }
)

it.each(BOTH)('refuses a plan while Workstreams is off: $name', async (target) => {
  const host = await openHost()
  await createPipeline(host, target.projectKey)
  const filed = await fileIssue(host, target)
  host.disable('workstreams')

  expect(await plan(host, target, filed)).toMatchObject({
    ok: false,
    details: { reason: 'workstreams_required' }
  })
  expect(await pendingIssueStarts(host, target)).toEqual([])
  expect(countWork(host, target.projectKey)).toMatchObject(NOTHING_STARTED)
  await publishRow(host, target, 'Workstreams off', filed.id)
})

it('frees the issue when the route is withdrawn between review and approval', async () => {
  const host = await openHost()
  const { filed, approve } = await reviewed(host, LOCAL_WORKTREE)
  withdrawStartRoute(host)

  expect(await approve()).toMatchObject({ status: 'refused', reason: 'incompatible' })
  expect(await readIssue(host, LOCAL_WORKTREE, filed.id)).toMatchObject({ status: 'todo' })
  expect(countWork(host, LOCAL_WORKTREE.projectKey)).toMatchObject(NOTHING_STARTED)
})

it('still checks the outcome of a committed start after the route is withdrawn', async () => {
  const host = await openHost()
  const { approve } = await reviewed(host, LOCAL_WORKTREE)
  await startUnconfirmed(host, approve)
  withdrawStartRoute(host)
  expect(await approve()).toMatchObject({ status: 'uncertain', reason: 'agent_unconfirmed' })

  host.agents.deliverLaunchEvidence()
  await runBackgroundWork(host)
  expect(await approve()).toMatchObject({ status: 'applied' })
  expect(host.agents.sessions.size).toBe(1)
})

// A manual Workstream starting no agent is proven in one-off-route.unit.test.ts.
it.each(BOTH)(
  'starts one orchestrator and no run for a picker Workstream start: $name',
  async (target) => {
    const host = await openHost()
    const { approve } = await reviewStart(host, target, await fileIssue(host, target), {
      provider: 'quirky.workstreams'
    })

    expect(await approve()).toMatchObject({ status: 'applied' })
    await runBackgroundWork(host)
    expect(countWork(host, target.projectKey)).toMatchObject({
      runsCreated: 0,
      sessionsStarted: 1,
      sessionsBoundToWorkstreams: 1
    })
  }
)

const WIDE_DESCRIPTION = '検'.repeat(22_000)
const jsonBytes = (text: string) => Buffer.byteLength(JSON.stringify(text))

it('gives the agent the reviewed text of a long CJK issue, cut at the byte limit', async () => {
  const target = LOCAL_WORKTREE
  const host = await openHost()
  await createPipeline(host, target.projectKey)
  const filed = await fileIssue(host, target, { description: WIDE_DESCRIPTION })
  const { approve, prompt } = await reviewStart(host, target, filed)

  expect(jsonBytes(prompt)).toBeGreaterThan(39_900)
  expect(jsonBytes(prompt)).toBeLessThanOrEqual(40_000)
  expect(prompt).toContain('This issue is too long to include in full')
  expect(await approve()).toMatchObject({ status: 'applied' })
  expect([...host.agents.launchPrompts.values()]).toEqual([expect.stringContaining(prompt)])
})

it('refuses stage instructions and a brief that are too large together, in bytes', async () => {
  const target = LOCAL_FOLDER
  const host = await openHost()
  await createPipeline(host, target.projectKey)
  changeDefinition(host, target, (definition) => {
    // under 60,000 characters with the brief, and over 60,000 bytes
    definition.stages[0]!.prompt = '指'.repeat(8_000)
  })
  const filed = await fileIssue(host, target, { description: WIDE_DESCRIPTION })
  const { approve } = await reviewStart(host, target, filed)

  expect(await approve()).toMatchObject({
    status: 'refused',
    reason: expect.stringContaining('too long for one agent brief')
  })
  expect(await readIssue(host, target, filed.id)).toMatchObject({ status: 'todo' })
  expect(readWorkstreams(host, target.projectKey)).toEqual([])
  expect(countWork(host, target.projectKey)).toMatchObject(NOTHING_STARTED)
})

it('settles a start whose agent is confirmed late and whose second stage is refused', async () => {
  const target = LOCAL_WORKTREE
  const host = await openHost()
  await createTwoStagePipeline(host, target, 'approval')
  const filed = await fileIssue(host, target)
  const { approve } = await reviewStart(host, target, filed)
  await startUnconfirmed(host, approve)
  host.agents.deliverLaunchEvidence()
  await runBackgroundWork(host)
  host.intercepts.set('quirky.workstreams sessions.launch', () => ({
    status: 'refused',
    code: 'not_ready',
    reason: 'Claude is turned off.'
  }))
  await handOver(host, target)
  await answerCard(host, target)
  expect(stageOf(host, target)).toBe('deliver')

  const outcome = await approve()
  expect(outcome).toMatchObject({ status: 'applied' })
  expect(outcome.reason).toContain('Claude is turned off.')
  expect(await pendingIssueStarts(host, target)).toEqual([])
  expect(await readIssue(host, target, filed.id)).toMatchObject({ status: 'in_progress' })
  expect(host.agents.sessions.size).toBe(1)
})
