import { expect, it } from 'vitest'
import {
  describeChildTasks,
  foldChildTasks,
  type ChildTaskEvent,
  type ChildTaskTree
} from '../packages/plugin-sdk/child-tasks'
import { CHILD_TASK_FIXTURES } from '../packages/plugin-sdk/child-tasks-fixtures'
import { sessionChildrenView, sessionChildOutcome } from './plugins/session-children'

function replay(events: ChildTaskEvent[], from: ChildTaskTree | null = null): ChildTaskTree {
  const tree = events.reduce((state, event) => foldChildTasks(state, event).tree, from)
  if (!tree) {
    throw new Error('Expected an open run')
  }
  return tree
}

function orders<Item>(items: Item[]): Item[][] {
  return items.length < 2
    ? [items]
    : items.flatMap((item, index) =>
        orders(items.toSpliced(index, 1)).map((rest) => [item, ...rest])
      )
}

it.each(CHILD_TASK_FIXTURES)('$name', ({ steps, view }) => {
  let tree: ChildTaskTree | null = null
  for (const { event, outcome } of steps) {
    // The JSON round trip is the restart: nothing may live outside the saved tree.
    const saved: ChildTaskTree | null = JSON.parse(JSON.stringify(tree))
    const folded = foldChildTasks(saved, event)
    expect(folded.outcome).toEqual(outcome)
    expect(sessionChildOutcome.parse(folded.outcome)).toEqual(outcome)
    tree = folded.tree
  }
  const described = tree && describeChildTasks(tree)
  expect(described).toMatchObject(view)
  expect(sessionChildrenView.parse(described)).toEqual(described)
})

const at = 5
const child = { childId: 'w', attempt: 1 }
const running = replay([
  {
    type: 'open',
    rootId: 'run-1',
    projectKey: 'project:service',
    hostId: 'local',
    generation: 1,
    policy: 'all-settled',
    allowance: {
      id: 'loop',
      parentId: null,
      state: 'open',
      limits: { costMicros: 100, concurrency: 2 }
    }
  },
  {
    type: 'attach',
    generation: 1,
    child: {
      id: 'w',
      parentId: 'run-1',
      projectKey: 'project:service',
      hostId: 'local',
      workspaceId: 'folder:notes',
      writes: true,
      leaseId: null,
      relation: { blocksCompletion: true, cancelWithParent: true, sharesBudget: true }
    },
    attempt: 1,
    opId: 'w:1',
    reservation: {
      opId: 'w:1',
      digest: 'sha:w',
      allowanceId: 'loop',
      kind: 'worker',
      pool: 'work',
      round: null,
      slots: 1,
      uses: {},
      metered: true,
      bound: { costMicros: 60, activeMs: null },
      boundKind: { costMicros: 'estimate', activeMs: 'none' }
    },
    at: 1
  },
  { type: 'dispatch', generation: 1, ...child, at: 2 }
])

it('ends the same whatever order evidence arrives in, how often, and across a restart', () => {
  const reading = { type: 'usage', ...child, quality: 'reported', at } as const
  const evidence: ChildTaskEvent[] = [
    { type: 'bind', ...child, sessionId: 'session-1', baselineMicros: 10, at },
    { type: 'observe', ...child, state: 'waiting', at },
    { ...reading, cumulativeMicros: 20, final: false },
    { ...reading, cumulativeMicros: 45, final: true },
    { type: 'end', ...child, outcome: 'succeeded', at },
    { type: 'end', ...child, outcome: 'unknown', proof: 'exited', at }
  ]
  for (const order of orders(evidence)) {
    const before = replay(order.slice(0, 2), running)
    const restarted = replay([{ type: 'resume', generation: 2, at }], before)
    const view = describeChildTasks(replay([...order, ...order], restarted))
    expect(view?.completion).toMatchObject({ status: 'complete', result: 'succeeded' })
    expect(view?.heldWorkspaces).toEqual([])
    expect(view?.budget).toMatchObject({
      spentMicros: 35,
      heldMicros: 0,
      remainingMicros: 65,
      remainingIsUpperBound: false,
      concurrency: { used: 0, limit: 2 }
    })
  }
})

it.each([
  ['a later tree', { ...running, version: 2 }],
  ['a later budget', { ...running, budget: { ...running.budget, version: 2 } }],
  ['a tree without the shared budget', { ...running, budget: undefined }]
])('refuses %s instead of guessing what it means', (_name, saved) => {
  // SAFETY: a store can hand over any shape, and these are the ones this version must not read.
  const unknown = saved as ChildTaskTree
  const { tree, outcome } = foldChildTasks(unknown, { type: 'resume', generation: 2, at })
  expect(outcome).toEqual({ ok: false, reason: 'unsupported-version' })
  expect(tree).toBe(unknown)
  expect(describeChildTasks(unknown)).toBeNull()
})
