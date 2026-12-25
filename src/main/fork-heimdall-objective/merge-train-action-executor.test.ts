import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecuteContext } from '../../shared/fork-heimdall/kind-contract'
import type { WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import type { ApplyNodeAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import { contract, enrollment, snapshot, TEST_LEASE } from './action-executor-test-fixtures'
import { computeWorkspaceContentIdentity } from './content-identity'
import { objectiveResultDigest, type ObjectiveSnapshotBinding } from './execution-context'
import { executeObjectiveApplyNode, recoverObjectiveApplyNode } from './merge-train-action-executor'
import { createObjectiveNodeCommit } from './merge-train-git'
import { ObjectiveDatabase } from './objective-database'
import {
  commitAll,
  createMergeTrainRepositoryFixture,
  git,
  gitText,
  type MergeTrainRepositoryFixture
} from './objective-git-test-fixtures'
import { ObjectiveStore } from './objective-store'
import { CONTRACT, ingest, WATCHER_ID } from './objective-store-test-fixtures'
import { cleanupTemporaryDirectories } from './objective-temp-workspace-test-fixtures'

vi.mock('./check-runner', () => ({ runCriterionCheck: vi.fn() }))

const NODE_DISPATCH_ID = 'dispatch-task-b'
const temporaryDirectories: string[] = []
let database: ObjectiveDatabase
let store: ObjectiveStore
let revisionId: string
let fixture: MergeTrainRepositoryFixture
let baseCommit: string

function moduleText(changedLine?: string): string {
  return Array.from({ length: 20 }, (_, index) =>
    index === 9 && changedLine !== undefined ? changedLine : `line ${index}`
  )
    .join('\n')
    .concat('\n')
}

function dispatchRecord(
  taskKey: 'task-a' | 'task-b',
  overrides: Partial<ObjectiveDispatchRecord>
): ObjectiveDispatchRecord {
  const task = store.getTask(revisionId, taskKey)
  if (!task) {
    throw new Error(`missing planned task ${taskKey}`)
  }
  return {
    attemptFingerprint: `attempt-${taskKey}`,
    watcherId: WATCHER_ID,
    executionHostId: 'local',
    revisionId,
    taskKey,
    planTaskDigest: objectiveResultDigest(task),
    dispatchId: `dispatch-${taskKey}`,
    workspaceId: `workspace-${taskKey}`,
    workspacePath: fixture.source,
    baseCommit,
    laneTaskKeys: [taskKey],
    sessionNodeCount: 1,
    state: 'waiting-to-apply',
    commitSha: null,
    appliedCommitSha: null,
    reportDigest: `report-digest-${taskKey}`,
    conflictPaths: [],
    conflictingTaskKeys: [],
    conflictingDispatchIds: [],
    createdAtMs: 1,
    completedAtMs: 2,
    terminalHandle: null,
    setupState: 'ready',
    reportPath: `.quirky/reports/${taskKey}.json`,
    report: {
      taskKey,
      summary: `Implemented ${taskKey}`,
      filesModified: ['module.txt'],
      criteriaSelfAssessment: [{ criterionIndex: 0, result: 'pass', note: 'Checked' }]
    },
    task,
    ...overrides
  }
}

async function nodeCommit(): Promise<string> {
  return (
    await createObjectiveNodeCommit(
      fixture.sourceTarget,
      { baseCommit, taskKey: 'task-b', title: 'Node B', reportedPaths: [] },
      TEST_LEASE
    )
  ).commitSha
}

function binding(): ObjectiveSnapshotBinding {
  return {
    enrollment: { ...enrollment, watcherId: WATCHER_ID },
    contract: { ...contract, workspaceKind: 'git' },
    target: fixture.enrolledTarget
  }
}

function applyAction(contentIdentity: string): ApplyNodeAction {
  return {
    kind: 'apply-node',
    capability: 'implement',
    visibility: 'local',
    recovery: 'replay-safe',
    contentIdentity,
    evidenceKey: 'apply:attempt-task-b',
    revisionId,
    taskKey: 'task-b',
    dispatchId: NODE_DISPATCH_ID
  }
}

const ledger: WatcherLedger = {
  watcherId: WATCHER_ID,
  entries: [
    {
      eventId: 'mailbox-task-b',
      watcherId: WATCHER_ID,
      atMs: 2,
      origin: 'owner',
      class: 'fact',
      kind: 'evidence',
      evidenceKind: 'orchestration-mailbox',
      payload: {
        type: 'worker_done',
        payload: {
          dispatchId: NODE_DISPATCH_ID,
          taskId: 'orchestration-task-b',
          outcome: 'succeeded',
          reportPath: '.quirky/reports/task-b.json',
          filesModified: ['module.txt']
        }
      }
    }
  ]
}

async function executeApply() {
  const contentIdentity = await computeWorkspaceContentIdentity(fixture.enrolledTarget)
  const context: ExecuteContext<ObjectiveWorld> = {
    snapshot: snapshot(contentIdentity),
    lease: TEST_LEASE,
    ledger,
    dispatchWorker: vi.fn()
  }
  return executeObjectiveApplyNode({
    action: applyAction(contentIdentity),
    binding: binding(),
    context,
    objectiveStore: store
  })
}

beforeEach(async () => {
  database = new ObjectiveDatabase(':memory:')
  store = new ObjectiveStore(database)
  revisionId = ingest(store).revisionId
  fixture = await createMergeTrainRepositoryFixture(temporaryDirectories, {
    tempPrefix: 'quirky-objective-apply-node-',
    repoId: 'merge-train-action-test-repo',
    userName: 'Merge Train Action Test',
    userEmail: 'merge-train-action@example.test'
  })
  await writeFile(join(fixture.source, 'module.txt'), moduleText())
  baseCommit = await commitAll(fixture.source, 'add module')
  await git(fixture.enrolled, ['reset', '--hard', baseCommit])
})

afterEach(async () => {
  database.close()
  await cleanupTemporaryDirectories(temporaryDirectories)
})

describe('objective node conflicts', () => {
  it('fails a node that conflicts with an operator commit and releases the train', async () => {
    await writeFile(join(fixture.source, 'module.txt'), moduleText('node change'))
    store.saveDispatch(dispatchRecord('task-b', { commitSha: await nodeCommit() }))
    await writeFile(join(fixture.enrolled, 'module.txt'), moduleText('operator change'))
    const operatorCommit = await commitAll(fixture.enrolled, 'operator change')
    store.setParallelNote(WATCHER_ID, 'Merge train paused by operator edits: module.txt')

    await expect(executeApply()).resolves.toMatchObject({
      effect: 'not-landed',
      failureClass: 'criteria',
      reason: 'objective-node-apply-conflict'
    })

    expect(store.dispatchForId(WATCHER_ID, NODE_DISPATCH_ID)).toMatchObject({
      state: 'failed',
      setupState: 'retained',
      conflictPaths: ['module.txt'],
      conflictingTaskKeys: [],
      conflictingDispatchIds: []
    })
    expect(store.parallelProjection(WATCHER_ID, CONTRACT).note).toBeUndefined()
    expect(await gitText(fixture.enrolled, ['rev-parse', 'HEAD'])).toBe(operatorCommit)
    expect(await readFile(join(fixture.enrolled, 'module.txt'), 'utf8')).toBe(
      moduleText('operator change')
    )
  })

  it('settles an attempt already stuck applying against an operator commit', async () => {
    await writeFile(join(fixture.source, 'module.txt'), moduleText('node change'))
    store.saveDispatch(
      dispatchRecord('task-b', {
        state: 'applying',
        commitSha: await nodeCommit(),
        conflictPaths: ['earlier.txt'],
        conflictingTaskKeys: ['task-a'],
        conflictingDispatchIds: ['dispatch-task-a']
      })
    )
    await writeFile(join(fixture.enrolled, 'module.txt'), moduleText('operator change'))
    await commitAll(fixture.enrolled, 'operator change')

    await expect(
      recoverObjectiveApplyNode({
        action: applyAction('content-before-restart'),
        binding: binding(),
        ledger,
        lease: TEST_LEASE,
        objectiveStore: store
      })
    ).resolves.toBe('not-landed')

    expect(store.dispatchForId(WATCHER_ID, NODE_DISPATCH_ID)).toMatchObject({
      state: 'failed',
      conflictPaths: ['module.txt'],
      conflictingTaskKeys: [],
      conflictingDispatchIds: []
    })
  })

  it('resolves a rename against the applied node that edited the old path', async () => {
    await rename(join(fixture.source, 'module.txt'), join(fixture.source, 'renamed.txt'))
    await writeFile(join(fixture.source, 'renamed.txt'), moduleText('node change'))
    store.saveDispatch(dispatchRecord('task-b', { commitSha: await nodeCommit() }))
    await writeFile(join(fixture.enrolled, 'module.txt'), moduleText('applied change'))
    const appliedCommitSha = await commitAll(fixture.enrolled, 'applied node')
    store.saveDispatch(
      dispatchRecord('task-a', {
        state: 'applied',
        commitSha: appliedCommitSha,
        appliedCommitSha
      })
    )

    await executeApply()

    expect(store.dispatchForId(WATCHER_ID, NODE_DISPATCH_ID)).toMatchObject({
      state: 'resolving-conflict',
      conflictPaths: ['renamed.txt'],
      conflictingTaskKeys: ['task-a'],
      conflictingDispatchIds: ['dispatch-task-a']
    })
  })
})
