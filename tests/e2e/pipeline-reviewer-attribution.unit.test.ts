import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { FakeWorkstreamsProvider } from '../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import { pipelineDefinitionSchema } from '../../plugins/pipelines/src/domain/pipeline-schema'
import { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import { createFakeScopePort } from '../../plugins/pipelines/src/engine/scope-port'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { saveReplaySettings } from '../../plugins/pipelines/src/replay/replay-settings'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import pipelines from '../../plugins/pipelines/src/worker'
import { handoffIdIn, openPipelinesTools, recordStarts } from './helpers/pipelines-agent-tools'

const projectKey = 'folder:notes'
const cleanups: (() => void)[] = []
afterEach(() => {
  pipelines.dispose?.()
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

const gates: GateExecutionPorts = {
  readWorkspaceState: async () => ({ state: 'folder', activeSessions: 0 }),
  runSnapshot: async () => {
    throw new Error('No stage here runs a command')
  }
}
type Stage = z.input<typeof pipelineDefinitionSchema>['stages'][number]
const stageOf = (id: string, more: Partial<Stage> = {}): Stage => ({
  id,
  name: id,
  prompt: `Do the ${id}.`,
  gate: { kind: 'reviewer' },
  ...more
})

/** One-off runs in a folder, driven only by what the agents' own instructions say. */
class FolderRuns {
  readonly profile = mkdtempSync(join(tmpdir(), 'pipelines-reviewers-'))
  readonly workstreams = new FakeWorkstreamsProvider()
  readonly starts = recordStarts(this.workstreams)
  readonly db = new PipelinesDb(this.profile)
  readonly runs = new PipelineRunStore(this.db)
  private readonly library = new DefinitionLibrary(this.db)
  private worker: Awaited<ReturnType<typeof openPipelinesTools>> | null = null

  constructor() {
    cleanups.push(() => {
      this.db.close()
      rmSync(this.profile, { recursive: true, force: true })
    })
    saveReplaySettings(this.db, projectKey, { keepContent: true, retentionDays: 30 }, Date.now())
  }

  /** The plugin after it was loaded again, with nothing but its database. */
  async restart() {
    pipelines.dispose?.()
    const { profile, workstreams } = this
    this.worker = await openPipelinesTools({ profile, projectKey, workstreams, gates })
    return this.worker
  }

  async tools() {
    return this.worker ?? (await this.restart())
  }

  async tool(name: string, input: Record<string, unknown>) {
    return (await this.tools()).tool(name, input)
  }

  async start(id: string, stages: Stage[]): Promise<string> {
    const { revision } = this.library.create(projectKey, {
      id,
      name: id,
      starter: 'blank',
      actor: 'owner'
    })
    this.library.saveDefinition(projectKey, {
      definition: pipelineDefinitionSchema.parse({ id, name: id, stages }),
      expectedRevision: revision,
      actor: 'owner'
    })
    await this.tool('one_off_start', {
      operationId: `start-${id}`,
      workspaceId: `folder:${id}`,
      pipelineId: id,
      goal: 'Keep the notes in order.'
    })
    const run = this.runs.listActiveOneOffs(projectKey).find(({ pipelineId }) => pipelineId === id)
    if (!run) {
      throw new Error('The run did not start')
    }
    return run.runId
  }

  /** Hands the first stage's work over without a verdict, and starts the reviewer it then needs. */
  async review(runId: string, stageId: string) {
    const author = this.starts.at(-1)
    await this.advance(runId, stageId, { handoffId: author && handoffIdIn(author) })
    await (await this.tools()).tick()
    return this.newest('check')
  }

  /** A second reviewer beside the first, as nothing but a direct start can ask for. */
  async reviewBeside(runId: string, stageId: string) {
    const engine = new PipelineEngine({
      runs: this.runs,
      library: this.library,
      scope: createFakeScopePort(this.workstreams),
      gates
    })
    await engine.launchStageWorker(projectKey, {
      runId,
      stageId,
      memberKey: 'primary',
      role: 'check',
      operationId: `beside-${runId}`,
      enabledAgents: [{ agent: 'codex', defaultModel: null, isStructuredNativeChat: true }]
    })
    return this.newest('check')
  }

  newest(role: 'work' | 'check') {
    const start = this.starts.at(-1)
    if (start?.role !== role) {
      throw new Error(`Expected a ${role} agent to be the last one started`)
    }
    return start
  }

  /** Named by the newest launch unless told otherwise, so that only the report ID decides. */
  advance(runId: string, stageId: string, more = {}) {
    const launch = this.starts.at(-1)?.operationId
    return this.tool('stage_advance', { runId, stageId, launch, ...more })
  }

  verdict(runId: string, stageId: string, handoffId: string | undefined, more = {}) {
    return this.tool('stage_verdict', {
      runId,
      stageId,
      launch: this.starts.at(-1)?.operationId,
      status: 'fail',
      summary: 'The notes are out of order.',
      ...(handoffId ? { handoffId } : {}),
      ...more
    })
  }

  stage(runId: string, stageId: string) {
    const stage = this.runs.getRun(projectKey, runId)?.stages[stageId]
    if (!stage) {
      throw new Error('The stage is gone')
    }
    return stage
  }

  sessionOf(runId: string, stageId: string, agent: string) {
    return this.stage(runId, stageId).sessions.find(
      (session) => session.role === 'check' && session.agent === agent
    )?.sessionId
  }

  reviews(runId: string) {
    return this.runs.replay.ledger
      .records(projectKey, runId)
      .filter((record) => record.record === 'review')
  }
}

it('ties two reviewers of a folder to their own launches, also after a restart, and shows their IDs to nobody', async () => {
  const printed = (['log', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined)
  )
  const f = new FolderRuns()
  const runId = await f.start('tidy', [stageOf('sort')])
  expect(handoffIdIn(f.newest('work'))).toBeUndefined()

  // The first reviewer starts, but the answer is lost, so the plugin asks again after a restart.
  f.workstreams.faults.failNextStartWorkerWithTimeout = true
  const asked = await f.review(runId, 'sort')
  expect(f.stage(runId, 'sort').sessions).toHaveLength(1)
  await (await f.restart()).tick()
  const first = f.newest('check')
  expect(first).toEqual(asked)
  const second = await f.reviewBeside(runId, 'sort')
  // A run that checks launches takes a verdict only from the newest reviewer, and never has two.
  const run = f.runs.getRun(projectKey, runId)
  delete run?.oneOff?.launchFence
  if (run) {
    f.runs.commitRun(run)
  }
  await f.restart()

  const ids = [first, second].map((start) => handoffIdIn(start) ?? '')
  expect(new Set(ids).size).toBe(2)
  const [one = '', two = ''] = ids
  await f.verdict(runId, 'sort', two, {
    summary: `I am\n${two}.`,
    findings: [{ id: 'order', observed: `Told to use ${two}` }, 'dates']
  })
  await f.verdict(runId, 'sort', one, { status: 'pass' })
  await f.verdict(runId, 'sort', two)
  const answer = await f.advance(runId, 'sort', { handoffNote: `By\n${one}` })

  const [claude, codex] = ['claude', 'codex'].map((agent) => f.sessionOf(runId, 'sort', agent))
  const reviews = f.reviews(runId)
  expect(reviews.map(({ sessionId, outcome }) => [sessionId, outcome])).toEqual([
    [codex, 'failed'],
    [claude, 'passed'],
    [codex, 'failed']
  ])
  const chargeOf = new Map(
    f.runs.replay.ledger
      .records(projectKey, runId)
      .flatMap((record) =>
        record.record === 'launch' ? [[record.sessionId, record.chargeId] as const] : []
      )
  )
  for (const { sessionId, chargeIds, elapsedMs, independence } of reviews) {
    expect(chargeIds).toEqual([chargeOf.get(sessionId)])
    expect(elapsedMs).toEqual(expect.any(Number))
    expect(independence).toBe('unchecked')
  }
  expect(reviews.map(({ retryOf }) => retryOf)).toEqual([null, null, reviews[0]?.key])

  // It stays that session's charge after the gate failed, but no longer one review's time.
  await f.verdict(runId, 'sort', two)
  expect(f.reviews(runId).at(-1)).toMatchObject({
    sessionId: codex,
    chargeIds: reviews[0]?.chargeIds,
    elapsedMs: { unknown: 'started_for_earlier_attempt' }
  })

  const { runs, workstreams } = f
  const bodies = runs.replay.artifacts
    .availability(projectKey, runId)
    .map(({ artifact }) => runs.replay.artifacts.read(projectKey, artifact.id, 0))
    .map((page) =>
      page?.state === 'available' ? Buffer.from(page.base64, 'base64').toString('utf8') : ''
    )
  expect(bodies.join()).toContain('[handoffId shown only to this session]')
  const { provide } = await f.tools()
  const readable = JSON.stringify([
    answer,
    bodies,
    await f.tool('runs_get', { runId }),
    await provide('provide.runs.get', { runId }),
    await provide('provide.v2.runs.get', { runId }),
    await provide('provide.v2.runs.evidence', { runId }),
    runs.getRun(projectKey, runId),
    workstreams.handle(projectKey, 'scope.changes', {}),
    printed.map(({ mock }) => mock.calls)
  ])
  for (const id of ids) {
    expect(readable).not.toContain(id)
  }
})

it('records what names no reviewer of the stage without giving it to one, and the gate reads it as before', async () => {
  const f = new FolderRuns()
  const other = await f.start('other', [stageOf('sort')])
  const elsewhere = handoffIdIn(await f.review(other, 'sort'))
  const runId = await f.start('tidy', [stageOf('sort'), stageOf('check')])
  const earlier = handoffIdIn(await f.review(runId, 'sort'))
  await f.verdict(runId, 'sort', earlier, { status: 'pass' })
  await f.advance(runId, 'sort')
  const [card] = f.stage(runId, 'sort').decisions
  f.workstreams.settleDecision({
    scopeId: f.runs.getRun(projectKey, runId)?.scopeId ?? '',
    decisionId: card?.decisionId ?? '',
    optionId: 'approve',
    text: null,
    settledBy: 'owner'
  })
  await (await f.tools()).tick()
  await f.review(runId, 'check')

  await f.verdict(runId, 'check', undefined)
  await f.verdict(runId, 'check', 'made-up')
  await f.verdict(runId, 'check', elsewhere)
  await f.verdict(runId, 'check', earlier)
  const unknown = (reason: string) => ({
    elapsedMs: { unknown: reason },
    chargeIds: { unknown: reason }
  })
  const reviews = f.reviews(runId).filter(({ stageId }) => stageId === 'check')
  expect(reviews).toMatchObject([
    { sessionId: 'tool:trusted-local:runtime', ...unknown('session_unknown') },
    { sessionId: 'unresolved:handoff_id_unknown', ...unknown('handoff_id_unknown') },
    { sessionId: 'unresolved:handoff_id_unknown', ...unknown('handoff_id_unknown') },
    {
      sessionId: 'unresolved:handoff_id_of_another_stage',
      ...unknown('handoff_id_of_another_stage')
    }
  ])
  expect(JSON.stringify(f.runs.getRun(projectKey, runId))).not.toContain('made-up')
  await f.advance(runId, 'check')
  expect(f.stage(runId, 'check').gateResults.at(-1)).toMatchObject({ reason: 'reviewer_rejected' })
})

it('gives a reviewer with a handoff one ID, and refuses the one it replaced', async () => {
  const f = new FolderRuns()
  const runId = await f.start('tidy', [stageOf('sort', { handoff: { policy: 'clean' } })])
  const author = handoffIdIn(f.newest('work'))
  // The author may still report, and is on record as the author.
  await f.verdict(runId, 'sort', author)
  expect(f.reviews(runId).at(-1)?.chargeIds).toEqual({ unknown: 'handoff_id_of_an_author' })

  const lostStart = await f.review(runId, 'sort')
  const lost = handoffIdIn(lostStart)
  const session = f.stage(runId, 'sort').sessions.at(-1)
  expect(lost).not.toBe(session?.handoff?.id)
  f.workstreams.finishWorker({
    scopeId: f.runs.getRun(projectKey, runId)?.scopeId ?? '',
    sessionId: session?.sessionId ?? '',
    outcome: 'crashed'
  })
  await (await f.tools()).tick()
  const replacement = handoffIdIn(f.newest('check'))
  expect(replacement).not.toBe(lost)
  for (const id of [lost, author, 'made-up', f.stage(runId, 'sort').startingHandoff?.id]) {
    await expect(f.verdict(runId, 'sort', id)).rejects.toThrow('session_replaced')
  }
  await expect(f.verdict(runId, 'sort', lost, { launch: lostStart.operationId })).rejects.toThrow(
    'stage_worker_mismatch'
  )
  await f.verdict(runId, 'sort', replacement)
  const latest = f.stage(runId, 'sort').sessions.at(-1)
  expect(f.reviews(runId).at(-1)?.sessionId).toBe(latest?.sessionId)
  expect(f.stage(runId, 'sort').verdicts.at(-1)?.handoffId).toBe(latest?.handoff?.id)
})
