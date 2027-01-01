import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VerificationChecklist, VerificationStatus } from '../../shared/verification-checklist'
import { PiDurableSessionTools } from './durable-session-tools'
import { writeInputDigest } from './durable-tool-executor'
import { durableScopeKey } from './durable-tool-scope'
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
  waiting?: () => boolean | null
  waitingUnknown?: boolean
  disconnect?: () => boolean
  deliveryFailures?: string[]
  files?: () => string
  projectKey?: () => string | null
  resolveWorkspacePath?: () => Promise<string>
}) {
  const settled: string[] = []
  const sent: Sent[] = []
  const reader = {
    current: async () => checklistWith(options.status()),
    files: async () => options.files?.() ?? 'rev',
    decideCorrection: options.decide,
    settleCorrection: (operationId: string, state: string) => {
      settled.push(`${operationId}:${state}`)
    }
  }
  const tools = new PiDurableSessionTools({
    tools: {
      resolveWorkspacePath: options.resolveWorkspacePath ?? (async () => workspace),
      pinnedPath: () => null,
      projectKey: options.projectKey ? async () => options.projectKey?.() ?? null : undefined,
      readCheckPlan: () => reader as never,
      correctionsLeft: options.left ?? (() => null),
      personMessageWaiting: options.waitingUnknown
        ? async () => null
        : options.waiting
          ? async () => () => (options.waiting ? options.waiting() : false)
          : undefined,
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
      if (options.disconnect?.()) {
        throw new Error('host disconnected')
      }
      return null
    },
    noteVerification: () => undefined,
    onDeliveryFailure: (what: string) => options.deliveryFailures?.push(what),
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
    await second.tools.declareTools()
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

describe('a newer instruction races a delayed verification wake', () => {
  function waitingOf(run: unknown): () => boolean | null {
    if (run && typeof run === 'object' && 'messageWaiting' in run) {
      const waiting = run.messageWaiting
      if (typeof waiting === 'function') {
        // SAFETY: narrowed to a function above; the harness only ever passes CorrectionRuns.
        return waiting as () => boolean | null
      }
    }
    throw new Error('decision run without a messageWaiting predicate')
  }
  it('spends no correction while the instruction waits, even across a disconnect, then exactly one', async () => {
    const state = { waiting: false, disconnected: false }
    let status: VerificationStatus = 'pending'
    const failures: string[] = []
    const runs: unknown[] = []
    const decisions = [
      { action: 'finish', reason: 'message-waiting', remaining: 1, operationId: null },
      {
        action: 'correct',
        operationId: 'op-race',
        remaining: 0,
        message: 'fix',
        budget: { workMs: 1, costMicros: 1 }
      }
    ]
    const decide = async (run: unknown) => {
      runs.push(run)
      return decisions[Math.min(runs.length - 1, decisions.length - 1)]
    }
    const options = {
      status: () => status,
      left: () => 1,
      decide,
      waiting: () => state.waiting,
      disconnect: () => state.disconnected,
      deliveryFailures: failures
    }
    const first = harness(options)
    await first.verify('req-race')
    expect(new PiDurableToolReceipts(directory).openVerificationWaits()).toEqual([
      { requestKey: 'req-race', revisionDigest: 'rev' }
    ])
    await vi.waitFor(() => expect(wakes(first.sent)).toHaveLength(1))
    state.waiting = true
    status = 'failed'
    state.disconnected = true
    wakeDurableVerification('session-1')
    await vi.waitFor(() => expect(failures).toHaveLength(1))
    expect(runs).toEqual([])
    state.disconnected = false
    const second = harness(options)
    await second.tools.declareTools()
    await vi.waitFor(() => expect(wakes(second.sent)).toHaveLength(1))
    await second.verify('req-race')
    expect(runs).toHaveLength(1)
    expect(waitingOf(runs[0])()).toBe(true)
    expect(second.settled).toEqual([])
    expect(new PiDurableToolReceipts(directory).openVerificationWaits()).toEqual([])
    const answer = second.sent.find((entry) => entry.payload.call === 'c-req-race')
    const result = answer?.payload.result as { correctionAllowed?: boolean }
    expect(result.correctionAllowed).not.toBe(true)
    state.waiting = false
    await second.verify('req-race')
    await second.verify('req-race', 1)
    await second.verify('req-race', 1)
    expect(runs).toHaveLength(2)
    expect(second.settled).toEqual(['op-race:started'])
  })

  it('judges a delayed wake on the current files, not the parked revision', async () => {
    let status: VerificationStatus = 'pending'
    let files = 'rev-a'
    const { verify, sent } = harness({ status: () => status, files: () => files })
    await verify('req-stale')
    expect(new PiDurableToolReceipts(directory).openVerificationWaits()).toEqual([
      { requestKey: 'req-stale', revisionDigest: 'rev-a' }
    ])
    files = 'rev-b'
    status = 'passed'
    await verify('req-stale')
    const answer = sent.findLast((entry) => entry.payload.call === 'c-req-stale')
    const result = answer?.payload.result as { status: string; revisionDigest: string }
    expect(result).toMatchObject({ status: 'passed', revisionDigest: 'rev-b' })
    expect(new PiDurableToolReceipts(directory).openVerificationWaits()).toEqual([])
  })

  it('suppresses a reserved correction when an instruction lands during the decision', async () => {
    let waitingNow = false
    let atAdmission: boolean | null = null
    const runs: unknown[] = []
    const decide = async (run: unknown) => {
      runs.push(run)
      atAdmission = waitingOf(run)()
      waitingNow = true
      return {
        action: 'correct',
        operationId: 'op-late',
        remaining: 0,
        message: 'fix',
        budget: { workMs: 1, costMicros: 1 }
      }
    }
    const { verify, settled, sent } = harness({
      status: () => 'failed',
      left: () => 1,
      decide,
      waiting: () => waitingNow
    })
    await verify('req-late')
    expect(atAdmission).toBe(false)
    expect(settled).toEqual(['op-late:not-continued'])
    expect(new PiDurableToolReceipts(directory).correctionReservation('req-late')).not.toBeNull()
    const answer = sent.find((entry) => entry.payload.call === 'c-req-late')
    const result = answer?.payload.result as { correctionAllowed?: boolean }
    expect(result.correctionAllowed).not.toBe(true)
    waitingNow = false
    await verify('req-late')
    await verify('req-late', 1)
    expect(runs).toHaveLength(1)
    expect(settled).toEqual(['op-late:not-continued'])
  })

  it('fails closed when the journal cannot be read on a real host', async () => {
    let waitingAtDecide: boolean | null = null
    const decide = async (run: unknown) => {
      waitingAtDecide = waitingOf(run)()
      return { action: 'finish', reason: 'message-waiting', remaining: 1, operationId: null }
    }
    const { verify, settled } = harness({
      status: () => 'failed',
      left: () => 1,
      decide,
      waitingUnknown: true
    })
    await verify('req-unknown')
    expect(waitingAtDecide).toBe(true)
    expect(settled).toEqual([])
  })

  it('keeps the legacy no-service path when no waiting provider is wired', async () => {
    let waitingAtDecide: boolean | null = null
    const decide = async (run: unknown) => {
      waitingAtDecide = waitingOf(run)()
      return {
        action: 'correct',
        operationId: 'op-legacy',
        remaining: 0,
        message: 'fix',
        budget: { workMs: 1, costMicros: 1 }
      }
    }
    const { verify, settled } = harness({ status: () => 'failed', left: () => 1, decide })
    await verify('req-legacy')
    expect(waitingAtDecide).toBe(false)
    await verify('req-legacy', 1)
    expect(settled).toEqual(['op-legacy:started'])
  })

  it('suppresses a reserved correction when the journal is lost after reservation', async () => {
    let lost = false
    const decide = async (run: unknown) => {
      expect(waitingOf(run)()).toBe(false)
      lost = true
      return {
        action: 'correct',
        operationId: 'op-lost',
        remaining: 0,
        message: 'fix',
        budget: { workMs: 1, costMicros: 1 }
      }
    }
    const { verify, settled, sent } = harness({
      status: () => 'failed',
      left: () => 1,
      decide,
      waiting: () => (lost ? null : false)
    })
    await verify('req-lost')
    expect(settled).toEqual(['op-lost:not-continued'])
    expect(new PiDurableToolReceipts(directory).correctionReservation('req-lost')).not.toBeNull()
    const answer = sent.find((entry) => entry.payload.call === 'c-req-lost')
    const result = answer?.payload.result as { correctionAllowed?: boolean }
    expect(result.correctionAllowed).not.toBe(true)
  })

  it('spends nothing when the live journal read throws during the decision', async () => {
    const decide = async (run: unknown) => {
      waitingOf(run)()
      return {
        action: 'correct',
        operationId: 'op-throw',
        remaining: 0,
        message: 'fix',
        budget: { workMs: 1, costMicros: 1 }
      }
    }
    const { verify, settled } = harness({
      status: () => 'failed',
      left: () => 1,
      decide,
      waiting: () => {
        throw new Error('journal gone')
      }
    })
    await verify('req-throw')
    expect(settled).toEqual([])
  })

  it('suppresses a reserved correction when the chat stops during the decision', async () => {
    let stopIt: (() => void) | null = null
    const decide = async () => {
      stopIt?.()
      return {
        action: 'correct',
        operationId: 'op-stop',
        remaining: 0,
        message: 'fix',
        budget: { workMs: 1, costMicros: 1 }
      }
    }
    const { tools, verify, settled } = harness({ status: () => 'failed', left: () => 1, decide })
    stopIt = () => tools.stop()
    await verify('req-stop')
    expect(settled).toEqual(['op-stop:not-continued'])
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

describe('a write awaiting admission across stop and revive', () => {
  it('does not land a write admitted before stop when a new dispatch revives the chat', async () => {
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    let calls = 0
    const receipts = new PiDurableToolReceipts(directory)
    const scopeKey = durableScopeKey({
      hostId: 'local',
      workspaceId: 'folder:chat-workspace',
      kind: 'folder',
      root: realpathSync(workspace),
      projectKey: 'project:test',
      grantEstablished: true
    })
    const digestOf = (content: string) =>
      writeInputDigest({ path: 'note.txt', content, expectedDigest: null })
    receipts.recordApproval('task-1', digestOf('stale\n'), true, Date.now() + 60_000, scopeKey)
    receipts.recordApproval('task-2', digestOf('fresh\n'), true, Date.now() + 60_000, scopeKey)
    const { tools, sent } = harness({
      status: () => 'passed',
      projectKey: () => 'project:test',
      resolveWorkspacePath: async () => {
        calls += 1
        if (calls === 1) {
          entered.resolve()
          await gate.promise
        }
        return workspace
      }
    })
    const write = (call: string, operationId: string, taskId: string, content: string) => {
      const inputDigest = digestOf(content)
      return tools.answer({
        type: 'tool-request',
        call,
        kind: 'write',
        taskId,
        operationId,
        path: 'note.txt',
        content,
        expectedDigest: null,
        inputDigest
      })
    }
    const pending = write('w1', 'op-1', 'task-1', 'stale\n')
    await entered.promise
    tools.stop()
    tools.revive()
    gate.resolve()
    await pending
    expect(sent.find((entry) => entry.payload.call === 'w1')?.payload).toMatchObject({
      ok: false,
      code: 'stopped'
    })
    expect(existsSync(join(workspace, 'note.txt'))).toBe(false)
    expect(
      new PiDurableToolReceipts(directory).approval('task-1', digestOf('stale\n'))?.consumed
    ).toBe(false)
    await write('w2', 'op-2', 'task-2', 'fresh\n')
    expect(sent.find((entry) => entry.payload.call === 'w2')?.payload).toMatchObject({ ok: true })
    expect(readFileSync(join(workspace, 'note.txt'), 'utf8')).toBe('fresh\n')
  })
})
