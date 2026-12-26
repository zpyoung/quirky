import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VerificationChecklist, VerificationStatus } from '../../shared/verification-checklist'
import { PiDurableSessionTools } from './durable-session-tools'
import { PiDurableToolReceipts } from './durable-tool-receipts'
import { wakeDurableVerification } from './durable-verification-wakes'

let directory: string
let workspace: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quirky-session-tools-'))
  workspace = mkdtempSync(join(tmpdir(), 'quirky-session-tools-ws-'))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
  rmSync(workspace, { recursive: true, force: true })
})

function checklistWith(status: VerificationStatus): VerificationChecklist {
  return {
    version: 1,
    revision: 'r1',
    input: { kind: 'git-worktree', id: null },
    checkedAt: 1,
    impact: 'known',
    requirements: { coverage: 'none', revision: null },
    items: [{ id: 'unit', title: 'unit', kind: 'tests', status, reason: null, evidence: [] }],
    omitted: 0,
    openCount: status === 'passed' ? 0 : 1
  }
}

function harness(options: {
  status: () => VerificationStatus
  left?: () => number | null
  decide?: (run: unknown) => Promise<unknown>
  admitChild?: (parentTaskId: string, detached: boolean) => void
  recordChild?: (frame: { parent: string }) => string | null
  cancelled?: unknown[]
  delivered?: string[]
}) {
  const settled: string[] = []
  const sent: Sent[] = []
  const reader = {
    current: async () => checklistWith(options.status()),
    files: async () => 'rev',
    decideCorrection: options.decide,
    settleCorrection: (operationId: string, state: string) => {
      settled.push(`${operationId}:${state}`)
    }
  }
  const tools = new PiDurableSessionTools({
    tools: {
      resolveWorkspacePath: async () => workspace,
      pinnedPath: () => null,
      readCheckPlan: () => reader as never,
      correctionsLeft: options.left ?? (() => null),
      admitChild: options.admitChild
        ? (_sessionId, parentTaskId, detached) => {
            options.admitChild?.(parentTaskId, detached)
            return 'pd-test-root'
          }
        : undefined,
      recordChild: options.recordChild
        ? (_sessionId, frame) => options.recordChild?.(frame) ?? null
        : undefined,
      cancelChildren: options.cancelled
        ? (_sessionId, roots) => options.cancelled?.push(roots)
        : undefined,
      deliverChildren: options.delivered
        ? (sessionId) => options.delivered?.push(sessionId)
        : undefined
    },
    hostId: 'local',
    workspaceId: 'folder:chat-workspace',
    sessionId: 'session-1',
    directory,
    toolBuild: 'test',
    // SAFETY: the stub implements only the lane surface the constructor touches.
    lane: { apply: () => undefined, isRequestRow: () => false, openTurnId: 'turn-1' } as never,
    isActive: () => true,
    request: async (command: string, payload: Record<string, unknown>) => {
      sent.push({ command, payload })
      return null
    },
    noteVerification: () => undefined,
    noteChild: () => undefined,
    onToolFailure: () => undefined,
    turnId: () => 'turn-1'
  })
  const verify = (requestKey: string, correctionsSpent?: number) =>
    tools.answer({
      type: 'tool-request',
      call: `c-${requestKey}`,
      kind: 'verify',
      requestKey,
      ...(correctionsSpent === undefined ? {} : { correctionsSpent })
    })
  return { tools, settled, sent, verify }
}

type Sent = { command: string; payload: Record<string, unknown> }
const wakes = (sent: Sent[]) => sent.filter((entry) => entry.command === 'verification-wake')

describe('verification wakes through the shared checklist publish', () => {
  it('parks pending evidence on a persisted wait, reconciles once, then wakes per publish', async () => {
    let status: VerificationStatus = 'pending'
    const { verify, sent } = harness({ status: () => status })
    await verify('req-1')
    const receipts = new PiDurableToolReceipts(directory)
    expect(receipts.openVerificationWaits()).toEqual([
      { requestKey: 'req-1', revisionDigest: 'rev' }
    ])
    // First registration reconciles immediately (a publish may have raced the read).
    await vi.waitFor(() => expect(wakes(sent)).toHaveLength(1))
    expect(wakes(sent)[0]?.payload).toEqual({ requestKey: 'req-1' })
    wakeDurableVerification('session-1')
    await vi.waitFor(() => expect(wakes(sent)).toHaveLength(2))
    status = 'passed'
    await verify('req-1')
    expect(new PiDurableToolReceipts(directory).openVerificationWaits()).toEqual([])
    wakeDurableVerification('session-1')
    expect(wakes(sent)).toHaveLength(2)
  })

  it('rebinds a persisted wait after a restart and reconciles it with one wake', async () => {
    const first = harness({ status: () => 'pending' })
    await first.verify('req-9')
    const second = harness({ status: () => 'pending' })
    await vi.waitFor(() => expect(wakes(second.sent)).toHaveLength(1))
    expect(wakes(second.sent)[0]?.payload).toEqual({ requestKey: 'req-9' })
    second.tools.stop()
  })

  it('clears the wait on stop so a later publish wakes nothing', async () => {
    const { tools, verify, sent } = harness({ status: () => 'pending' })
    await verify('req-2')
    await vi.waitFor(() => expect(wakes(sent)).toHaveLength(1))
    tools.stop()
    expect(new PiDurableToolReceipts(directory).openVerificationWaits()).toEqual([])
    wakeDurableVerification('session-1')
    expect(wakes(sent)).toHaveLength(1)
  })
})

describe('correction reservation settlement across restarts', () => {
  it('settles a taken correction as started, exactly once', async () => {
    let status: VerificationStatus = 'failed'
    const { verify, settled } = harness({
      status: () => status,
      left: () => 1,
      decide: async () => ({
        action: 'correct',
        operationId: 'op-1',
        remaining: 0,
        message: 'fix',
        budget: { workMs: 1, costMicros: 1 }
      })
    })
    await verify('req-1')
    status = 'passed'
    await verify('req-1', 1)
    await verify('req-1', 1)
    expect(settled).toEqual(['op-1:started'])
  })

  it('settles an untaken reservation as not-continued after a restart, and never again', async () => {
    const first = harness({
      status: () => 'failed',
      left: () => 1,
      decide: async () => ({
        action: 'correct',
        operationId: 'op-2',
        remaining: 0,
        message: 'fix',
        budget: { workMs: 1, costMicros: 1 }
      })
    })
    await first.verify('req-2')
    // The host process exits here: the reservation was never settled in memory.
    const second = harness({ status: () => 'failed', left: () => 0 })
    second.tools.settlePendingCorrections()
    expect(second.settled).toEqual(['op-2:not-continued'])
    const third = harness({ status: () => 'failed', left: () => 0 })
    third.tools.settlePendingCorrections()
    expect(third.settled).toEqual([])
  })
})

describe('child admission before creation', () => {
  it('refuses the child when admission refuses', async () => {
    const { tools, sent } = harness({
      status: () => 'passed',
      admitChild: () => {
        throw new Error('child-budget-unknown')
      }
    })
    await tools.answer({
      type: 'tool-request',
      call: 'admit-1',
      kind: 'admit-child',
      taskId: 'task-1',
      detached: false
    })
    const reply = sent.find((entry) => entry.payload.call === 'admit-1')
    expect(reply?.payload.ok).toBe(false)
    expect(reply?.payload.code).toBe('child-refused')
  })

  it('admits and delivers children at run end', async () => {
    const admitted: string[] = []
    const delivered: string[] = []
    const { tools, sent } = harness({
      status: () => 'passed',
      delivered,
      admitChild: (parentTaskId) => {
        admitted.push(parentTaskId)
      }
    })
    await tools.answer({
      type: 'tool-request',
      call: 'admit-2',
      kind: 'admit-child',
      taskId: 'task-2',
      detached: true
    })
    expect(admitted).toEqual(['task-2'])
    expect(sent.find((entry) => entry.payload.call === 'admit-2')?.payload.ok).toBe(true)
    tools.runEnded()
    expect(delivered).toEqual(['session-1'])
  })
})

describe('persisted child roots across a cold restart', () => {
  it('records the admitted root and passes it to stop before any new frame', async () => {
    const cancelled: unknown[] = []
    const admitted: string[] = []
    const { tools, sent } = harness({
      status: () => 'passed',
      cancelled,
      admitChild: (parentTaskId) => {
        admitted.push(parentTaskId)
      }
    })
    await tools.answer({
      type: 'tool-request',
      call: 'admit-cold',
      kind: 'admit-child',
      taskId: 'task-cold',
      detached: false
    })
    expect(sent.find((entry) => entry.payload.call === 'admit-cold')?.payload.ok).toBe(true)
    expect(new PiDurableToolReceipts(directory).childRoots()).toEqual([
      { parentTaskId: 'task-cold', rootId: 'pd-test-root' }
    ])
    tools.stop()
    expect(cancelled).toEqual([[{ parentTaskId: 'task-cold', rootId: 'pd-test-root' }]])
  })

  it('records a frame-first root returned by recordChild', async () => {
    const { tools } = harness({
      status: () => 'passed',
      recordChild: () => 'pd-frame-root'
    })
    tools.handle({
      type: 'child-state',
      child: 'child-1',
      parent: 'task-9',
      state: 'running',
      detached: false
    })
    await vi.waitFor(() =>
      expect(new PiDurableToolReceipts(directory).childRoots()).toEqual([
        { parentTaskId: 'task-9', rootId: 'pd-frame-root' }
      ])
    )
  })
})
