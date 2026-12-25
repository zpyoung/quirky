import { describe, expect, it } from 'vitest'
import type { AttemptEntry } from '../fork-heimdall/ledger-types'
import type { ObjectiveConflictSchedulingMode } from './conflict-scheduling-types'
import type { ObjectiveConflictSchedule } from './conflict-scheduling'
import { decideObjective } from './decision'
import { attempt, ledger, node, projection, snapshot, task } from './decision-test-harness'
import type { ObjectiveDependencyWait } from './dependency-wait-types'
import type { ObjectiveNodeProjection } from './detail-types'
import type { ObjectiveAction } from './objective-actions'
import type { ObjectiveDispatchRecord } from './parallel-types'
import type { ObjectivePlanTask } from './plan-schema'

const SHARED = 'src/shared.ts'
const touches = (taskKey: string, ...declaredPaths: string[]): ObjectivePlanTask =>
  task(taskKey, { declaredPaths })
const ranges = (taskKey: string, ...territory: string[]): ObjectivePlanTask =>
  task(taskKey, { territory })

function dispatchAction(taskKey: string): Extract<ObjectiveAction, { kind: 'dispatch-node' }> {
  return {
    kind: 'dispatch-node',
    capability: 'implement',
    visibility: 'local',
    contentIdentity: 'content-current',
    evidenceKey: `revision-1:${taskKey}`,
    revisionId: 'revision-1',
    taskKey,
    depsOrchestrationIds: []
  }
}

function dispatchRecord(
  planTask: ObjectivePlanTask,
  state: ObjectiveDispatchRecord['state'] = 'running',
  changed?: string[]
): ObjectiveDispatchRecord {
  const { taskKey } = planTask
  return {
    attemptFingerprint: `fingerprint-dispatch-${taskKey}`,
    watcherId: 'watcher-1',
    executionHostId: 'local',
    revisionId: 'revision-1',
    taskKey,
    dispatchId: `dispatch-${taskKey}`,
    workspaceId: `workspace-${taskKey}`,
    workspacePath: `/workspaces/${taskKey}`,
    baseCommit: 'base-commit',
    laneTaskKeys: [taskKey],
    sessionNodeCount: 1,
    state,
    commitSha: changed ? `commit-${taskKey}` : null,
    appliedCommitSha: state === 'applied' ? `applied-${taskKey}` : null,
    reportDigest: changed ? `report-${taskKey}` : null,
    conflictPaths: [],
    conflictingTaskKeys: [],
    conflictingDispatchIds: [],
    planTaskDigest: `plan-digest-${taskKey}`,
    createdAtMs: 10,
    completedAtMs: changed ? 20 : null,
    terminalHandle: null,
    setupState: 'ready',
    reportPath: null,
    report: changed
      ? { taskKey, summary: 'Done', filesModified: changed, criteriaSelfAssessment: [] }
      : null,
    task: planTask
  }
}

const running = (taskKey: string): AttemptEntry =>
  attempt(dispatchAction(taskKey), { dispatchId: `dispatch-${taskKey}` })

function decide(args: {
  tasks: ObjectivePlanTask[]
  nodes?: ObjectiveNodeProjection[]
  dispatches?: ObjectiveDispatchRecord[]
  attempts?: AttemptEntry[]
  dependencyWaits?: ObjectiveDependencyWait[]
  slots?: number
  mode?: ObjectiveConflictSchedulingMode
  ownerConfigured?: boolean
}) {
  const { tasks, dispatches = [], mode = 'enforce' } = args
  const nodes = args.nodes ?? tasks.map(({ taskKey, deps }) => node(taskKey, { deps }))
  const world = snapshot(projection({ nodes }), {
    parallel: {
      effectiveMaxConcurrency: args.slots ?? 2,
      runningCount: dispatches.filter(({ state }) => state === 'running').length,
      dispatches
    },
    conflictScheduling: {
      mode,
      problem: null,
      tasks: tasks.map(({ taskKey, declaredPaths, territory }) => ({
        taskKey,
        declaredPaths,
        territory
      })),
      records: []
    },
    dependencyWaits: args.dependencyWaits ?? []
  })
  const observed: ObjectiveConflictSchedule[] = []
  const decision = decideObjective(
    world,
    ledger(args.attempts),
    args.ownerConfigured ?? false,
    (schedule) => observed.push(schedule)
  )
  return { decision, constraints: observed[0]?.constraints ?? null, nodes }
}

const succeeded = (taskKey: string): ObjectiveNodeProjection =>
  node(taskKey, { state: 'succeeded', orchestrationTaskId: `task-${taskKey}` })

describe('conflict-aware dispatch', () => {
  const tasks = [touches('a', SHARED), touches('b', SHARED), touches('c', 'src/c.ts')]

  it('fills the second slot with independent work, then waits for the shared file', () => {
    // no dispatch is projected yet: both came from this tick, so only the ledger knows them
    const second = decide({ tasks, attempts: [running('a')] })
    expect(second.decision.action).toMatchObject({ kind: 'dispatch-node', taskKey: 'c' })
    expect(second.constraints).toEqual([
      {
        taskKey: 'b',
        writerTaskKey: 'a',
        writerAttemptFingerprint: 'fingerprint-dispatch-a',
        strength: 'hold',
        writerPathSource: 'planned',
        paths: [SHARED]
      }
    ])

    const third = decide({ tasks, attempts: [running('a'), running('c')], slots: 3 })
    expect(third.decision).toMatchObject({
      action: null,
      reason: 'node-in-flight',
      considered: [
        { phase: 'implementation' },
        {
          phase: 'conflict-scheduling',
          reason: 'held-for-live-writer',
          detail: `b waits for a: ${SHARED}`
        }
      ]
    })
  })

  it('releases the waiting task once the writer applied or was cancelled, not before', () => {
    const [a] = tasks
    const settled = attempt(dispatchAction('a'), {
      dispatchId: 'dispatch-a',
      state: 'settled',
      effect: 'landed'
    })
    const applied = decide({
      tasks,
      nodes: [succeeded('a'), node('b'), node('c')],
      dispatches: [dispatchRecord(a, 'applied', [SHARED])],
      attempts: [settled]
    })
    expect(applied.decision.action).toMatchObject({ kind: 'dispatch-node', taskKey: 'b' })

    // an amendment dropped a and its worker was stopped
    const cancelled = decide({
      tasks: tasks.slice(1),
      dispatches: [dispatchRecord(a, 'discarded')],
      attempts: [running('a')]
    })
    expect(cancelled.decision.action).toMatchObject({ kind: 'dispatch-node', taskKey: 'b' })

    const applying = decide({
      tasks: tasks.slice(0, 2),
      dispatches: [dispatchRecord(a, 'applying', [SHARED])],
      attempts: [running('a')]
    })
    expect(applying.decision.action).toBeNull()
  })

  it('compares a finished writer by the files it changed, not the files it planned', () => {
    const strayed = dispatchRecord(touches('a', 'src/planned.ts'), 'applying', ['src/c.ts'])
    const result = decide({
      tasks: [touches('a', 'src/planned.ts'), touches('b', 'src/planned.ts'), tasks[2]],
      dispatches: [strayed],
      attempts: [running('a')],
      slots: 3
    })
    expect(result.decision.action).toMatchObject({ taskKey: 'b' })
    expect(result.constraints).toMatchObject([{ taskKey: 'c', writerPathSource: 'reported' }])
  })

  it('ranks glob overlap last but never leaves a slot idle for it', () => {
    const broad = [ranges('a', 'src/**'), ranges('b', 'src/**'), ranges('c', 'docs/**')]
    const reordered = decide({ tasks: broad, attempts: [running('a')] })
    expect(reordered.decision.action).toMatchObject({ taskKey: 'c' })
    const lastSlot = decide({ tasks: broad.slice(0, 2), attempts: [running('a')] })
    expect(lastSlot.decision.action).toMatchObject({ taskKey: 'b' })
    expect(lastSlot.constraints).toMatchObject([{ taskKey: 'b', strength: 'prefer-later' }])
  })

  it('leaves tasks without path metadata in critical-path order', () => {
    const result = decide({
      tasks: [touches('a', SHARED), task('b'), task('c'), task('d', { deps: ['c'] })],
      attempts: [running('a')]
    })
    expect(result.decision.action).toMatchObject({ taskKey: 'c' })
    expect(result.constraints).toEqual([])
  })

  it('drops ordering an amendment made obsolete and keeps the declared edges', () => {
    const amended = [tasks[0], touches('b', 'src/b.ts'), task('c', { deps: ['b'] })]
    const { decision, constraints, nodes } = decide({
      tasks: amended,
      dispatches: [dispatchRecord(tasks[0])],
      attempts: [running('a')],
      slots: 3
    })
    expect(decision.action).toMatchObject({ taskKey: 'b', depsOrchestrationIds: [] })
    expect(constraints).toEqual([])
    expect(nodes.map(({ deps }) => deps)).toEqual([[], [], ['b']])
  })

  it('keeps holding for a writer it lost contact with', () => {
    const lost = attempt(dispatchAction('a'), {
      dispatchId: 'dispatch-a',
      state: 'settled',
      effect: 'indeterminate'
    })
    const result = decide({
      tasks: tasks.slice(0, 2),
      dispatches: [dispatchRecord(tasks[0])],
      attempts: [lost]
    })
    expect(result.decision).toMatchObject({ action: null, reason: 'node-in-flight', detail: 'a' })
  })

  it('stops holding for a lost attempt once its task succeeded another way', () => {
    const lost = attempt(dispatchAction('a'), {
      dispatchId: 'dispatch-a',
      state: 'settled',
      effect: 'indeterminate'
    })
    const result = decide({
      tasks: tasks.slice(0, 2),
      nodes: [succeeded('a'), node('b')],
      attempts: [lost]
    })
    expect(result.decision.action).toMatchObject({ kind: 'dispatch-node', taskKey: 'b' })
  })

  it('retries a dead writer once and holds the waiting task behind the retry', () => {
    const died: AttemptEntry = {
      ...attempt(dispatchAction('a'), {
        dispatchId: 'dispatch-a',
        state: 'settled',
        effect: 'not-landed'
      }),
      failureClass: 'infra'
    }
    const retry = decide({ tasks: tasks.slice(0, 2), attempts: [died] })
    expect(retry.decision.action).toMatchObject({
      taskKey: 'a',
      evidenceKey: 'revision-1:a:r0',
      retryOf: 'revision-1:a'
    })
    if (retry.decision.action === null) {
      throw new Error('Expected the retry to dispatch')
    }
    const retried = attempt(retry.decision.action, { dispatchId: 'dispatch-a-retry' })
    const waiting = decide({ tasks: tasks.slice(0, 2), attempts: [died, retried] })
    expect(waiting.decision.action).toBeNull()
    expect(waiting.constraints).toMatchObject([
      { taskKey: 'b', writerAttemptFingerprint: 'fingerprint-dispatch-a-retry' }
    ])
  })

  it('follows the retry of a lane task, not the dead attempt still marked running', () => {
    const lane = [task('setup'), task('a', { deps: ['setup'], declaredPaths: [SHARED] })]
    const retryAction = {
      ...dispatchAction('a'),
      evidenceKey: 'revision-1:a:r0',
      retryOf: 'revision-1:a'
    }
    const dead = { ...dispatchRecord(lane[1]), laneTaskKeys: ['setup', 'a'] }
    const retried = {
      ...dispatchRecord(lane[1], 'applying', ['src/actual.ts']),
      laneTaskKeys: ['setup', 'a'],
      attemptFingerprint: 'fingerprint-retry-a',
      dispatchId: 'retry-a',
      createdAtMs: 15
    }
    const died: AttemptEntry = {
      ...running('a'),
      state: 'settled',
      effect: 'not-landed',
      failureClass: 'infra'
    }
    const result = decide({
      tasks: [...lane, touches('b', SHARED), touches('c', 'src/actual.ts')],
      nodes: [succeeded('setup'), node('a', { deps: ['setup'] }), node('b'), node('c')],
      // the store lists finished dispatches first
      dispatches: [retried, dead],
      attempts: [died, attempt(retryAction, { dispatchId: 'retry-a' })],
      slots: 4
    })
    expect(result.decision.action).toMatchObject({ taskKey: 'b' })
    expect(result.constraints).toMatchObject([
      {
        taskKey: 'c',
        writerAttemptFingerprint: 'fingerprint-retry-a',
        writerPathSource: 'reported'
      }
    ])
  })

  it('keeps holding for a conflict resolver that used the last retry', () => {
    const original = attempt(dispatchAction('a'), {
      dispatchId: 'dispatch-a',
      state: 'settled',
      effect: 'landed'
    })
    const resolver = (ordinal: number) => ({
      ...dispatchAction('a'),
      evidenceKey: `revision-1:a:r${ordinal}`,
      retryOf: 'revision-1:a'
    })
    const result = decide({
      tasks: tasks.slice(0, 2),
      nodes: [node('a', { state: 'dispatched' }), node('b')],
      dispatches: [
        {
          ...dispatchRecord(tasks[0], 'resolving-conflict'),
          attemptFingerprint: 'fingerprint-resolver-1',
          dispatchId: 'resolver-1',
          conflictPaths: [SHARED]
        }
      ],
      attempts: [
        original,
        attempt(resolver(0), { dispatchId: 'resolver-0', state: 'settled', effect: 'landed' }),
        attempt(resolver(1), { dispatchId: 'resolver-1' })
      ]
    })
    expect(result.decision.action).toBeNull()
    expect(result.constraints).toMatchObject([
      { taskKey: 'b', writerAttemptFingerprint: 'fingerprint-resolver-1', strength: 'hold' }
    ])
    expect(result.decision).toMatchObject({
      reason: 'node-retry-exhausted',
      considered: [{}, { reason: 'held-for-live-writer' }]
    })
  })

  it('holds for an owner-directed retry of a task still projected as failed', () => {
    const failed: AttemptEntry = {
      ...attempt(dispatchAction('a'), {
        dispatchId: 'dispatch-a',
        state: 'settled',
        effect: 'not-landed'
      }),
      failureClass: 'criteria'
    }
    const ownerRetry = {
      ...dispatchAction('a'),
      evidenceKey: 'revision-1:a:owner-retry:content-current',
      retryOf: 'revision-1:a'
    }
    const nodes = [node('a', { state: 'failed' }), node('b')]
    const result = decide({
      tasks: tasks.slice(0, 2),
      nodes,
      attempts: [failed, attempt(ownerRetry, { dispatchId: 'owner-retry-a' })],
      ownerConfigured: true
    })
    expect(result.decision.action).toBeNull()
    expect(result.constraints).toMatchObject([
      { taskKey: 'b', writerAttemptFingerprint: 'fingerprint-owner-retry-a', strength: 'hold' }
    ])

    const stopped = decide({
      tasks: tasks.slice(0, 2),
      nodes,
      attempts: [failed],
      ownerConfigured: true
    })
    expect(stopped.decision.action).toMatchObject({ kind: 'dispatch-node', taskKey: 'b' })
  })

  it('holds for a resumed task whose wait the same tick still reads as open', () => {
    const asked = attempt(dispatchAction('a'), {
      dispatchId: 'dispatch-a',
      state: 'settled',
      effect: 'landed'
    })
    const suspended = {
      tasks: [tasks[0], touches('b', SHARED), task('provider')],
      nodes: [node('a', { state: 'dispatched' }), node('b'), succeeded('provider')],
      dispatches: [dispatchRecord(tasks[0], 'discarded', [SHARED])],
      dependencyWaits: [
        {
          operationId: 'revision-1:a:w1',
          revisionId: 'revision-1',
          taskKey: 'a',
          ordinal: 1,
          providerTaskKey: 'provider',
          requiredPaths: ['src/provider.ts'],
          requestReason: 'Needs the provider',
          dispatchId: 'dispatch-a',
          rootEvidenceKey: 'revision-1:a',
          state: 'woken' as const,
          reason: null,
          isolated: true,
          workerStoppedAtMs: 20,
          createdAtMs: 15
        }
      ]
    }
    const resume = decide({ ...suspended, attempts: [asked] })
    expect(resume.decision.action).toMatchObject({ taskKey: 'a', resumeOf: 'revision-1:a:w1' })
    if (resume.decision.action === null) {
      throw new Error('Expected the suspended task to resume')
    }

    const resumed = attempt(resume.decision.action, { dispatchId: 'resume-a' })
    const second = decide({ ...suspended, attempts: [asked, resumed] })
    expect(second.decision.action).toBeNull()
    expect(second.constraints).toMatchObject([
      { taskKey: 'b', writerAttemptFingerprint: 'fingerprint-resume-a', strength: 'hold' }
    ])
  })

  it('names the writer a task waits for even when an amendment dropped that writer', () => {
    const paths = Array.from({ length: 20 }, (_, index) => `src/shared-${index + 10}.ts`)
    const result = decide({
      tasks: [touches('b', ...paths)],
      dispatches: [dispatchRecord(touches('a', ...paths), 'applying', paths)]
    })
    expect(result.decision).toMatchObject({
      action: null,
      considered: [
        { phase: 'implementation' },
        {
          phase: 'conflict-scheduling',
          detail: `b waits for a: ${paths.slice(0, 8).join(', ')}, +12 more`
        }
      ]
    })
  })

  it('only observes in shadow mode and stays out of serial runs', () => {
    const shadow = decide({ tasks, attempts: [running('a')], mode: 'shadow' })
    const off = decide({ tasks, attempts: [running('a')], mode: 'off' })
    expect(shadow.decision).toEqual(off.decision)
    expect(shadow.decision.action).toMatchObject({ taskKey: 'b' })
    expect(shadow.constraints).toMatchObject([{ taskKey: 'b', strength: 'hold' }])
    expect(off.constraints).toBeNull()
    expect(decide({ tasks, slots: 1 }).constraints).toBeNull()
  })
})
