import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttemptEntry, WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import { attempt, ledger, task } from '../../shared/fork-heimdall-objective/decision-test-harness'
import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { contract, enrollment } from './action-executor-test-fixtures'
import { createObjectiveKind } from './kind'
import { OBJECTIVE_DATABASE_SCHEMA_VERSION, ObjectiveDatabase } from './objective-database'
import {
  createLandingRepositoryFixture,
  type LandingRepositoryFixture
} from './objective-git-test-fixtures'
import { ObjectiveStore } from './objective-store'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'

vi.mock('electron', () => ({}))

const SHARED = 'src/shared.ts'
const temporaryDirectories: string[] = []
const databases: ObjectiveDatabase[] = []

afterEach(async () => {
  for (const database of databases.splice(0)) {
    database.close()
  }
  await cleanupTemporaryDirectories(temporaryDirectories)
})

async function repository(): Promise<LandingRepositoryFixture> {
  return createLandingRepositoryFixture(temporaryDirectories, {
    tempPrefix: 'quirky-objective-conflict-',
    userName: 'Objective Integration',
    userEmail: 'objective@example.test'
  })
}

/** One host process: calling it again on the same fixture is a restart. */
function host(fixture: LandingRepositoryFixture, clock: { now: number }) {
  const database = new ObjectiveDatabase(fixture.parent)
  databases.push(database)
  const objectiveStore = new ObjectiveStore(database, () => clock.now)
  const runtimeTarget = fixture.target.kind === 'git' ? fixture.target.gitTarget : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of QuirkyRuntimeService; kind.read only resolves the Git target.
  const runtime = {
    resolveRuntimeGitTarget: async () => runtimeTarget
  } as unknown as QuirkyRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: kind.read and kind.decide never touch the persistence store.
  const kind = createObjectiveKind({ runtime, store: {} as unknown as Store, objectiveStore })
  const watcher = (watcherId: string): WatcherEnrollment => ({
    ...enrollment,
    watcherId,
    repoId: 'repo',
    worktreeId: `repo::${fixture.root}`,
    workspacePath: fixture.root,
    kindPayload: { ...contract, workspaceKind: 'git', maxConcurrency: 2 }
  })
  return {
    objectiveStore,
    /** The kernel's read, trace and decide steps for one tick. */
    async tick(watcherId: string, entries: AttemptEntry[], recoverAttempts?: () => void) {
      const snapshot = await kind.read(watcher(watcherId), { fresh: true })
      recoverAttempts?.()
      const watcherLedger: WatcherLedger = { ...ledger(entries), watcherId }
      return {
        trace: kind.describeSnapshot(snapshot).conflictScheduling,
        decision: kind.decide(snapshot, watcherLedger)
      }
    }
  }
}

const TASKS = [
  task('a', { declaredPaths: [SHARED], territory: ['src/**'] }),
  task('b', { declaredPaths: [SHARED], territory: ['src/**'] }),
  task('c', { declaredPaths: ['docs/c.md'], territory: ['docs/**'] })
]

function approvePlan(store: ObjectiveStore, watcherId: string): string {
  const { revisionId, digest } = store.ingestPlan({
    watcherId,
    revisionNumber: 1,
    dispatchId: `planner-${watcherId}`,
    report: { plan: TASKS },
    digest: 'plan-digest',
    createdAtMs: 100
  })
  store.activatePlan({ watcherId, revisionId, digest, approvedAtMs: 200 })
  return revisionId
}

function dispatchOf(
  watcherId: string,
  revisionId: string,
  taskKey: string
): { entry: AttemptEntry; record: ObjectiveDispatchRecord } {
  const planTask = TASKS.find((candidate) => candidate.taskKey === taskKey)
  if (!planTask) {
    throw new Error(`Unknown task ${taskKey}`)
  }
  const dispatchId = `dispatch-${watcherId}-${taskKey}`
  const entry = attempt(
    {
      kind: 'dispatch-node',
      capability: 'implement',
      visibility: 'local',
      contentIdentity: 'content-base',
      evidenceKey: `${revisionId}:${taskKey}`,
      revisionId,
      taskKey,
      depsOrchestrationIds: []
    },
    { dispatchId }
  )
  return {
    entry,
    record: {
      attemptFingerprint: entry.fingerprint,
      watcherId,
      executionHostId: 'local',
      revisionId,
      taskKey,
      dispatchId,
      workspaceId: `workspace-${dispatchId}`,
      workspacePath: `/workspaces/${dispatchId}`,
      baseCommit: 'base',
      laneTaskKeys: [taskKey],
      sessionNodeCount: 1,
      state: 'running',
      commitSha: null,
      appliedCommitSha: null,
      reportDigest: null,
      conflictPaths: [],
      conflictingTaskKeys: [],
      conflictingDispatchIds: [],
      planTaskDigest: `digest-${taskKey}`,
      createdAtMs: 1_000,
      completedAtMs: null,
      terminalHandle: null,
      setupState: 'ready',
      reportPath: null,
      report: null,
      task: planTask
    }
  }
}

function writeMode(fixture: LandingRepositoryFixture, contents: string): string {
  const path = join(fixture.parent, 'fork-heimdall-objective', 'conflict-scheduling.json')
  writeFileSync(path, contents)
  return path
}

describe('objective conflict scheduling on the host', () => {
  it('holds across a restart and records the wait, its cause and the real changes', async () => {
    const fixture = await repository()
    const clock = { now: 1_000 }
    const first = host(fixture, clock)
    const revisionId = approvePlan(first.objectiveStore, 'watcher-1')
    const a = dispatchOf('watcher-1', revisionId, 'a')
    first.objectiveStore.saveDispatch(a.record)
    writeMode(fixture, '{"mode":"enforce"}')
    expect((await first.tick('watcher-1', [a.entry])).decision.action).toMatchObject({
      taskKey: 'c'
    })

    clock.now = 5_000
    const restarted = host(fixture, clock)
    const c = dispatchOf('watcher-1', revisionId, 'c')
    const held = await restarted.tick('watcher-1', [a.entry, c.entry])
    expect(held.decision.action).toBeNull()
    expect(held.trace).toMatchObject({
      mode: 'enforce',
      waits: [
        {
          task: 'b',
          writer: 'a',
          reason: 'same-file',
          paths: [SHARED],
          sinceMs: 1_000,
          blockedMs: null,
          writerChangedPaths: null
        }
      ]
    })

    clock.now = 61_000
    restarted.objectiveStore.saveDispatch({
      ...a.record,
      state: 'applied',
      commitSha: 'commit-a',
      appliedCommitSha: 'applied-a',
      reportDigest: 'report-a',
      completedAtMs: 60_000,
      report: {
        taskKey: 'a',
        summary: 'Done',
        filesModified: [SHARED, 'src/extra.ts'],
        criteriaSelfAssessment: []
      }
    })
    const landed: AttemptEntry = { ...a.entry, state: 'settled', effect: 'landed' }
    await restarted.tick('watcher-1', [landed])
    expect((await restarted.tick('watcher-1', [landed])).trace).toMatchObject({
      waits: [
        {
          blockedMs: 60_000,
          releaseReason: 'writer-applied',
          writerChangedPaths: [SHARED, 'src/extra.ts'],
          taskChangedPaths: null
        }
      ]
    })
  })

  it('keeps the blocked time when recovery applies the writer after the snapshot was read', async () => {
    const fixture = await repository()
    const clock = { now: 1_000 }
    const { objectiveStore, tick } = host(fixture, clock)
    const revisionId = approvePlan(objectiveStore, 'watcher-1')
    const a = dispatchOf('watcher-1', revisionId, 'a')
    const applying: ObjectiveDispatchRecord = {
      ...a.record,
      state: 'applying',
      commitSha: 'commit-a',
      reportDigest: 'report-a',
      completedAtMs: 1_000,
      report: {
        taskKey: 'a',
        summary: 'Done',
        filesModified: [SHARED],
        criteriaSelfAssessment: []
      }
    }
    objectiveStore.saveDispatch(applying)
    writeMode(fixture, '{"mode":"enforce"}')
    await tick('watcher-1', [a.entry])

    clock.now = 61_000
    await tick('watcher-1', [a.entry], () =>
      objectiveStore.saveDispatch({ ...applying, state: 'applied', appliedCommitSha: 'applied-a' })
    )
    await tick('watcher-1', [])
    expect((await tick('watcher-1', [])).trace).toMatchObject({
      waits: [{ task: 'b', sinceMs: 1_000, blockedMs: 60_000, releaseReason: 'writer-applied' }]
    })
  })

  it('still decides from a database a newer build has upgraded', async () => {
    const fixture = await repository()
    const clock = { now: 1_000 }
    const { objectiveStore, tick } = host(fixture, clock)
    const revisionId = approvePlan(objectiveStore, 'watcher-1')
    const a = dispatchOf('watcher-1', revisionId, 'a')
    objectiveStore.saveDispatch(a.record)
    const path = writeMode(fixture, '{"mode":"shadow"}')
    const { decision } = await tick('watcher-1', [a.entry])
    databases
      .at(-1)
      ?.connection()
      .pragma(`user_version = ${OBJECTIVE_DATABASE_SCHEMA_VERSION + 1}`)

    const downgraded = host(fixture, clock)
    expect(databases.at(-1)?.isReadOnly()).toBe(true)
    writeMode(fixture, '{"mode":"enforce"}')
    expect((await downgraded.tick('watcher-1', [a.entry])).decision.action).toMatchObject({
      taskKey: 'c'
    })
    rmSync(path)
    expect((await downgraded.tick('watcher-1', [a.entry])).decision).toEqual(decision)
  })

  it('withdraws a wait when an amendment moves the task to another file', async () => {
    const fixture = await repository()
    const clock = { now: 1_000 }
    const { objectiveStore, tick } = host(fixture, clock)
    const revisionId = approvePlan(objectiveStore, 'watcher-1')
    const a = dispatchOf('watcher-1', revisionId, 'a')
    objectiveStore.saveDispatch(a.record)
    writeMode(fixture, '{"mode":"enforce"}')
    await tick('watcher-1', [a.entry])
    objectiveStore.amendRevision({
      watcherId: 'watcher-1',
      revisionId,
      amendedAtMs: 2_000,
      patch: {
        digest: 'amend-digest',
        attestation: 'Split the shared file',
        upsertTasks: [task('b', { declaredPaths: ['lib/b.ts'], territory: ['lib/**'] })],
        dropTaskKeys: ['c']
      }
    })
    expect((await tick('watcher-1', [a.entry])).decision.action).toMatchObject({ taskKey: 'b' })
    expect((await tick('watcher-1', [a.entry])).trace).toMatchObject({
      waits: [{ task: 'b', releaseReason: 'prediction-withdrawn' }]
    })
  })

  it('leaves decisions alone in shadow, records nothing when off, and closes waits on switch-off', async () => {
    const fixture = await repository()
    const clock = { now: 1_000 }
    const { objectiveStore, tick } = host(fixture, clock)
    const revisionId = approvePlan(objectiveStore, 'watcher-1')
    const a = dispatchOf('watcher-1', revisionId, 'a')
    objectiveStore.saveDispatch(a.record)

    const off = await tick('watcher-1', [a.entry])
    expect(off).toMatchObject({ trace: undefined, decision: { action: { taskKey: 'b' } } })

    const path = writeMode(fixture, '{"mode":"shadow"}')
    const shadow = await tick('watcher-1', [a.entry])
    expect(shadow.decision).toEqual(off.decision)
    // the first shadow snapshot was read before anything was recorded, so off left no rows
    expect(shadow.trace).toEqual({ mode: 'shadow', waits: [] })
    expect((await tick('watcher-1', [a.entry])).trace).toMatchObject({
      waits: [{ task: 'b', writer: 'a', mode: 'shadow', blockedMs: null }]
    })

    clock.now = 3_000
    writeFileSync(path, '{"mode":"enforced"}')
    const invalid = await tick('watcher-1', [a.entry])
    expect(invalid.decision).toEqual(off.decision)
    expect(invalid.trace).toMatchObject({
      mode: 'off',
      problem: expect.stringContaining('conflict-scheduling.json')
    })
    rmSync(path)
    expect((await tick('watcher-1', [a.entry])).trace).toBeUndefined()
    writeMode(fixture, '{"mode":"shadow"}')
    expect((await tick('watcher-1', [])).trace).toMatchObject({
      waits: [{ blockedMs: 2_000, releaseReason: 'scheduling-off' }]
    })
  })

  it('ignores the same path in another repository', async () => {
    const [one, two] = [await repository(), await repository()]
    const clock = { now: 1_000 }
    const busy = host(one, clock)
    const revisionId = approvePlan(busy.objectiveStore, 'watcher-1')
    busy.objectiveStore.saveDispatch(dispatchOf('watcher-1', revisionId, 'a').record)
    writeMode(one, '{"mode":"enforce"}')

    // same host database, different watcher and checkout
    const sibling = host({ ...two, parent: one.parent }, clock)
    approvePlan(sibling.objectiveStore, 'watcher-2')
    expect((await sibling.tick('watcher-2', [])).decision.action).toMatchObject({ taskKey: 'a' })
    expect((await sibling.tick('watcher-2', [])).trace).toEqual({ mode: 'enforce', waits: [] })
  })
})
