import { describe, expect, it } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/runtime-types'
import type { Worktree } from './workspace-list-sections'
import type { LoopWorktreeSummary } from '../../../src/shared/fork-loops/loop-types'
import { mobileWorktree } from './mobile-worktree-row.test-fixture'
import { areWorktreeListsEqual } from './worktree-list-snapshot'

function agent(overrides: Partial<RuntimeWorktreeAgentRow> = {}): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'agent-1',
    parentPaneKey: null,
    state: 'working',
    agentType: 'codex',
    prompt: 'fix mobile lag',
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 100,
    updatedAt: 200,
    ...overrides
  }
}

function done(
  outcome: 'success' | 'failure',
  stateStartedAt = 1
): NonNullable<RuntimeWorktreeAgentRow['mainAgent']> {
  return { state: 'done', outcome, stateStartedAt }
}

function worktree(overrides: Partial<Worktree> = {}): Worktree {
  return mobileWorktree({
    workspaceStatus: 'in-progress',
    liveTerminalCount: 1,
    hasAttachedPty: true,
    lastOutputAt: 1234,
    isActive: false,
    status: 'active',
    agents: [],
    ...overrides
  })
}

type Change = [before: Partial<Worktree>, after: Partial<Worktree>]

const child: Partial<Worktree> = { worktreeId: 'child', parentWorktreeId: 'parent' }
const instanced: Partial<Worktree> = {
  ...child,
  worktreeInstanceId: 'child-instance',
  lineageWorktreeInstanceId: 'child-instance',
  parentWorktreeInstanceId: 'parent-instance'
}
const withAgent = (overrides: Partial<RuntimeWorktreeAgentRow> = {}): Partial<Worktree> => ({
  agents: [agent(overrides)]
})

describe('areWorktreeListsEqual', () => {
  it('treats cloned snapshots with the same visible fields as equal', () => {
    expect(areWorktreeListsEqual([worktree(withAgent())], [worktree(withAgent())])).toBe(true)
  })

  it('detects order and field changes that affect the host list', () => {
    const a = worktree({ worktreeId: 'a' })
    const b = worktree({ worktreeId: 'b' })
    const renamed = worktree({ worktreeId: 'a', displayName: 'renamed' })

    expect(areWorktreeListsEqual([a, b], [b, a])).toBe(false)
    expect(areWorktreeListsEqual([a, b], [renamed, b])).toBe(false)
  })

  it.each<[string, ...Change[]]>([
    [
      'detects host visibility field changes',
      [{}, { isArchived: true }],
      [{}, { isMainWorktree: true }],
      [{}, { hasHostSidebarActivity: true }]
    ],
    [
      'detects workspace status changes',
      [{ workspaceStatus: 'in-progress' }, { workspaceStatus: 'in-review' }]
    ],
    [
      'detects manual order changes',
      [
        { manualOrder: 10, sortOrder: 1 },
        { manualOrder: 20, sortOrder: 1 }
      ]
    ],
    [
      'detects desktop ordering field changes',
      [
        { lastActivityAt: 10, createdAt: 1 },
        { lastActivityAt: 20, createdAt: 1 }
      ],
      [
        { lastActivityAt: 10, createdAt: 1 },
        { lastActivityAt: 10, createdAt: 2 }
      ]
    ],
    [
      'detects resume host and terminal platform changes',
      [{}, { hostId: 'ssh:box' }],
      [{ terminalPlatform: 'darwin' }, { terminalPlatform: 'linux' }]
    ],
    [
      'detects lineage changes',
      [child, { ...child, parentWorktreeId: 'parent-b' }],
      [child, { ...child, childWorktreeIds: ['grandchild'] }]
    ],
    [
      'detects lineage instance changes',
      [instanced, { ...instanced, parentWorktreeInstanceId: 'new-parent-instance' }]
    ],
    [
      'detects agent status changes',
      [withAgent({ state: 'working' }), withAgent({ state: 'waiting' })]
    ],
    [
      'detects a verdict change that leaves the interrupted flag as it was',
      [
        withAgent({ state: 'done', mainAgent: done('success') }),
        withAgent({ state: 'done', mainAgent: done('failure') })
      ]
    ],
    [
      'detects a main agent failing while its subagents keep the row working',
      [withAgent(), withAgent({ mainAgent: done('failure') })]
    ],
    [
      'detects monitoring mode changes within working',
      [withAgent(), withAgent({ workingMode: 'monitoring' })]
    ],
    [
      'detects workspace monitoring mode changes within working',
      [{ status: 'working' }, { status: 'working', workingMode: 'monitoring' }]
    ]
  ])('%s', (_name, ...changes) => {
    for (const [before, after] of changes) {
      expect(areWorktreeListsEqual([worktree(before)], [worktree(after)])).toBe(false)
    }
  })

  it('detects the main agent clock moving, which dates a failure', () => {
    const at = (stateStartedAt: number) => [
      worktree(withAgent({ mainAgent: done('failure', stateStartedAt) }))
    ]

    expect(areWorktreeListsEqual(at(1), at(2))).toBe(false)
    expect(areWorktreeListsEqual(at(1), at(1))).toBe(true)
  })

  // The host drops Stopping on letting go of a session without moving any clock the row carries.
  it("detects the host's Stopping coming and going with nothing else moved", () => {
    const stopping = (value: boolean) => [
      worktree(
        withAgent({
          mainAgent: { state: 'working', stateStartedAt: 1, ...(value ? { stopping: true } : {}) }
        })
      )
    ]

    expect(areWorktreeListsEqual(stopping(false), stopping(true))).toBe(false)
    expect(areWorktreeListsEqual(stopping(true), stopping(false))).toBe(false)
    expect(areWorktreeListsEqual(stopping(true), stopping(true))).toBe(true)
  })

  describe('loop summaries', () => {
    function loopSummary(
      primary: Partial<LoopWorktreeSummary['primary']> = {},
      loopCount = 1
    ): LoopWorktreeSummary {
      return {
        loopCount,
        primary: { id: 'l1', name: 'l1', state: 'running', iterationsCompleted: 1, ...primary }
      }
    }

    it('treats equal rendered loop fields as equal', () => {
      expect(
        areWorktreeListsEqual(
          [{ ...worktree(), loop: loopSummary({ maxIterations: 5 }) }],
          [{ ...worktree(), loop: loopSummary({ maxIterations: 5 }) }]
        )
      ).toBe(true)
    })

    it('detects a loop appearing or disappearing', () => {
      expect(areWorktreeListsEqual([worktree()], [{ ...worktree(), loop: loopSummary() }])).toBe(
        false
      )
      expect(areWorktreeListsEqual([{ ...worktree(), loop: loopSummary() }], [worktree()])).toBe(
        false
      )
    })

    it.each([
      ['loopCount', loopSummary({}, 2)],
      ['id', loopSummary({ id: 'l2' })],
      ['state', loopSummary({ state: 'needs-you' })],
      ['pauseReason', loopSummary({ state: 'paused', pauseReason: 'user' })],
      ['iterationsCompleted', loopSummary({ iterationsCompleted: 2 })],
      ['maxIterations', loopSummary({ maxIterations: 9 })]
    ])('detects a %s change', (_field, changed) => {
      expect(
        areWorktreeListsEqual(
          [{ ...worktree(), loop: loopSummary() }],
          [{ ...worktree(), loop: changed }]
        )
      ).toBe(false)
    })
  })
})
