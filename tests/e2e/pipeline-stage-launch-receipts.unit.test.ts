import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { FakeWorkstreamsProvider } from '../../plugins/pipelines/src/contracts/fake-workstreams-provider'
import { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../plugins/pipelines/src/engine/run-store'
import {
  decideStageLaunch,
  STAGE_LAUNCH
} from '../../plugins/pipelines/src/engine/stage-launch-intent'
import { createFakeScopePort } from '../../plugins/pipelines/src/engine/scope-port'
import type { GateExecutionPorts } from '../../plugins/pipelines/src/gates/gate-evaluator'
import { DefinitionLibrary } from '../../plugins/pipelines/src/library/definition-library'
import { OneOffCoordinator } from '../../plugins/pipelines/src/one-off/one-off-coordinator'
import { ONE_OFF_STAGE_AGENTS } from '../../plugins/pipelines/src/one-off/one-off-stage-launch'
import { PipelinesDb } from '../../plugins/pipelines/src/store/pipelines-db'
import { EFFECT_DECISION_FIXTURES } from '../../src/packages/plugin-sdk/effect-receipts-fixtures'

const PROJECT = 'project:a'
const opened: { directory: string; db: PipelinesDb }[] = []

afterEach(() => {
  for (const { directory, db } of opened.splice(0)) {
    db.db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

function store(): { db: PipelinesDb; runs: PipelineRunStore } {
  const directory = mkdtempSync(join(tmpdir(), 'pipeline-launch-receipts-'))
  const db = new PipelinesDb(directory)
  opened.push({ directory, db })
  return { db, runs: new PipelineRunStore(db) }
}

// a `failed` launch is proven never started, so Pipelines replaces it instead of consulting this.
// The boundary has no lookup, so the only observation a saved launch ever meets is `unsupported`.
const cases = EFFECT_DECISION_FIXTURES.flatMap(({ name, stored, current, observed, expected }) =>
  stored &&
  stored.state !== 'failed' &&
  (observed === 'unsupported' || stored.state === 'succeeded' || stored.state === 'canceled')
    ? [{ name, stored, current, expected }]
    : []
)

it.each(cases)('decides a saved stage launch: $name', ({ stored, current, expected }) => {
  const { db, runs } = store()
  runs.beginEffect(PROJECT, 'launch-1', STAGE_LAUNCH, { identity: stored.identity })
  db.db.prepare('UPDATE effect_receipts SET status = ?').run(stored.state)

  expect(decideStageLaunch(runs.readEffect(PROJECT, 'launch-1', STAGE_LAUNCH), current)).toBe(
    expected
  )
})

it('replaces a saved request only after it is proven never to have started', () => {
  const { runs } = store()
  const save = (prompt: string) =>
    runs.beginEffect(PROJECT, 'launch-1', STAGE_LAUNCH, { request: { prompt } })
  const settle = (status: 'succeeded' | 'failed' | 'unknown') =>
    runs.settleEffect(PROJECT, {
      operationId: 'launch-1',
      kind: STAGE_LAUNCH,
      status,
      result: {}
    })
  const saved = () => runs.readEffect(PROJECT, 'launch-1', STAGE_LAUNCH)

  save('first')
  settle('unknown')
  save('second')
  expect(saved()).toMatchObject({ status: 'unknown', payload: { request: { prompt: 'first' } } })

  settle('failed')
  save('third')
  expect(saved()).toMatchObject({ status: 'executing', payload: { request: { prompt: 'third' } } })

  settle('succeeded')
  expect(saved()?.payload).toEqual({ request: {} })
})

async function unansweredStart() {
  const { db, runs } = store()
  const library = new DefinitionLibrary(db, { persistFiles: false })
  const scope = createFakeScopePort(new FakeWorkstreamsProvider())
  const gates: GateExecutionPorts = {
    readWorkspaceState: async () => ({ state: 'folder', activeSessions: 0 }),
    runSnapshot: async () => {
      throw new Error('No check runs here')
    }
  }
  const engine = new PipelineEngine({ runs, library, scope, gates })
  library.create(PROJECT, { id: 'check', name: 'Check', starter: 'blank', actor: 'user' })
  const startWorker = vi.spyOn(scope, 'startWorker').mockRejectedValueOnce(new Error('timed out'))
  const oneOff = new OneOffCoordinator({ runs, library, scope, gates, engine })
  const started = await oneOff.start(PROJECT, {
    operationId: 'start-1',
    workspaceId: 'folder:notes',
    workspaceLabel: 'notes',
    pipelineId: 'check',
    goal: 'Check recovery',
    startedBy: 'user'
  })
  if (started.status !== 'started') {
    throw new Error(started.reason)
  }
  const { runId } = started.run
  return {
    runs,
    scope,
    engine,
    startWorker,
    runId,
    readRun: () => runs.getRun(PROJECT, runId)!,
    advance: () => engine.advanceStage(PROJECT, { runId, stageId: 'work' })
  }
}

it('never sends the author\u2019s unanswered launch for a reviewer', async () => {
  const { engine, runId, startWorker } = await unansweredStart()
  const author = startWorker.mock.calls[0]![1]

  await engine.launchStageWorker(PROJECT, {
    runId,
    stageId: 'work',
    memberKey: author.memberKey,
    role: 'check',
    operationId: 'review-1',
    enabledAgents: ONE_OFF_STAGE_AGENTS
  })

  expect(startWorker.mock.calls[1]![1]).toMatchObject({ operationId: 'review-1', role: 'check' })
})

it('reopens a check an exit left behind, so its unanswered launch can be sent again', async () => {
  const { runs, readRun, advance } = await unansweredStart()
  const orphan = readRun()
  orphan.stages.work!.status = 'checking-gate'
  orphan.revision += 1
  runs.commitRun(orphan)

  await expect(advance()).rejects.toThrow('stage_worker_unconfirmed')
  expect(readRun().stages.work?.status).toBe('open')
})

it('starts no check for a stage whose next launch was saved while its scope was read', async () => {
  const { runs, scope, startWorker, readRun, advance } = await unansweredStart()
  const { operationId } = startWorker.mock.calls[0]![1]
  const { payload } = runs.readEffect(PROJECT, operationId, STAGE_LAUNCH)!
  runs.settleEffect(PROJECT, { operationId, kind: STAGE_LAUNCH, status: 'failed', result: {} })
  const before = readRun()
  const read = scope.get.bind(scope)
  vi.spyOn(scope, 'get').mockImplementationOnce(async (...args) => {
    runs.beginEffect(PROJECT, operationId, STAGE_LAUNCH, payload)
    return read(...args)
  })

  await expect(advance()).rejects.toThrow('stage_worker_unconfirmed')
  expect(readRun()).toEqual(before)
})
