import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  VerificationChecklist,
  VerificationItem,
  VerificationStatus
} from '../../shared/verification-checklist'
import { PiDurableToolApprovals } from './durable-tool-approvals'
import {
  PiDurableToolExecutor,
  digestOfText,
  writeInputDigest,
  type PiDurableWriteRequest
} from './durable-tool-executor'
import { PiDurableToolReceipts } from './durable-tool-receipts'
import {
  PiDurableToolRefusal,
  PiDurableToolScopeResolver,
  durableScopeKey
} from './durable-tool-scope'
import { PiDurableSessionTools } from './durable-session-tools'
import { durableVerificationVerdict } from './durable-verification'

let root: string
let state: string
let receiptsDir: string

/** The scope key the test executor's resolver pins for `root` under its test grant. */
function scopeKeyForRoot(): string {
  return durableScopeKey({
    hostId: 'local',
    workspaceId: 'folder:chat-workspace',
    kind: 'folder',
    root: realpathSync(root),
    projectKey: 'project:test',
    grantEstablished: true
  })
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pi-durable-tools-root-'))
  state = mkdtempSync(join(tmpdir(), 'pi-durable-tools-state-'))
  receiptsDir = join(state, 'session')
  mkdirSync(receiptsDir, { recursive: true })
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(state, { recursive: true, force: true })
})

function executor(
  options: {
    build?: string
    workspaceId?: string
    active?: () => boolean
    resolvePath?: (workspaceId: string) => Promise<string>
    receipts?: PiDurableToolReceipts
    consumeApproval?: (request: PiDurableWriteRequest, scopeKey: string) => void
    onReceiptFailed?: (error: unknown) => void
  } = {}
) {
  const resolver = new PiDurableToolScopeResolver(
    {
      hostId: 'local',
      resolveWorkspacePath: options.resolvePath ?? (async () => root),
      projectKey: async () => 'project:test'
    },
    options.workspaceId ?? 'folder:chat-workspace'
  )
  const receipts = options.receipts ?? new PiDurableToolReceipts(receiptsDir)
  const toolExecutor = new PiDurableToolExecutor({
    resolveScope: () => resolver.resolve(),
    receipts,
    isActive: options.active ?? (() => true),
    toolBuild: options.build ?? '0.1.2',
    consumeApproval: options.consumeApproval,
    onReceiptFailed: options.onReceiptFailed
  })
  return { resolver, receipts, executor: toolExecutor }
}

function writeRequest(overrides: Partial<PiDurableWriteRequest> = {}): PiDurableWriteRequest {
  const content = overrides.content ?? 'hello\n'
  const path = overrides.path ?? 'note.txt'
  const expectedDigest = overrides.expectedDigest ?? null
  return {
    operationId: 'op-1',
    taskId: 'task-1',
    path,
    content,
    expectedDigest,
    inputDigest: writeInputDigest({ path, content, expectedDigest }),
    ...overrides
  }
}

async function refused(promise: Promise<unknown>): Promise<PiDurableToolRefusal> {
  try {
    await promise
  } catch (error) {
    if (error instanceof PiDurableToolRefusal) {
      return error
    }
    throw error
  }
  throw new Error('expected a refusal')
}

describe('scoped tool scope', () => {
  it('resolves a folder workspace and pins its root across operations', async () => {
    const { resolver } = executor()
    const scope = await resolver.resolve()
    expect(scope).toMatchObject({
      hostId: 'local',
      workspaceId: 'folder:chat-workspace',
      kind: 'folder'
    })
    expect(await resolver.resolve()).toBe(scope)
  })

  it('refuses a moved root instead of spending the grant elsewhere', async () => {
    const other = mkdtempSync(join(tmpdir(), 'pi-durable-tools-other-'))
    let current = root
    const { resolver } = executor({ resolvePath: async () => current })
    await resolver.resolve()
    current = other
    const refusalError = await refused(resolver.resolve())
    expect(refusalError.code).toBe('moved-root')
    rmSync(other, { recursive: true, force: true })
  })

  it('resolves a git worktree workspace and pins its root across operations', async () => {
    const { resolver } = executor({ workspaceId: 'worktree:chat-worktree' })
    const scope = await resolver.resolve()
    expect(scope).toMatchObject({
      hostId: 'local',
      workspaceId: 'worktree:chat-worktree',
      kind: 'worktree'
    })
    expect(await resolver.resolve()).toBe(scope)
  })

  it('writes inside a worktree scope and refuses the moved root there too', async () => {
    const other = mkdtempSync(join(tmpdir(), 'pi-durable-tools-wt-other-'))
    let current = root
    const { executor: tools } = executor({
      workspaceId: 'worktree:chat-worktree',
      resolvePath: async () => current
    })
    const written = await tools.writeFile(writeRequest())
    expect(written.status).toBe('applied')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('hello\n')
    current = other
    const refusalError = await refused(
      tools.writeFile(writeRequest({ operationId: 'op-2', taskId: 'task-2', path: 'second.txt' }))
    )
    expect(refusalError.code).toBe('moved-root')
    expect(existsSync(join(other, 'second.txt'))).toBe(false)
    rmSync(other, { recursive: true, force: true })
  })
})

describe('scoped read and write tools', () => {
  it('binds the worker digest format to the host canonical input', () => {
    const request = { path: 'a.txt', content: 'body\n', expectedDigest: 'abc' }
    const canonical = JSON.stringify({
      content: request.content,
      expectedDigest: request.expectedDigest,
      path: request.path,
      tool: 'write_file'
    })
    expect(writeInputDigest(request)).toBe(
      createHash('sha256').update(canonical, 'utf8').digest('hex')
    )
  })

  it('writes a new file, then reads it back with its digest', async () => {
    const { executor: tools } = executor()
    const written = await tools.writeFile(writeRequest())
    expect(written.status).toBe('applied')
    expect(written.postimageDigest).toBe(digestOfText('hello\n'))
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('hello\n')
    const read = await tools.readFile('note.txt')
    expect(read).toMatchObject({ content: 'hello\n', digest: written.postimageDigest })
  })

  it('refuses symlink escape, parent escape and .git paths without touching anything', async () => {
    const outside = join(state, 'outside.txt')
    writeFileSync(outside, 'secret\n')
    symlinkSync(outside, join(root, 'linked.txt'))
    const { executor: tools } = executor()
    expect((await refused(tools.readFile('linked.txt'))).code).toBe('symlink')
    expect((await refused(tools.readFile('../outside.txt'))).code).toBe('path-escape')
    for (const path of ['.git/config', '.GIT/config']) {
      expect((await refused(tools.writeFile(writeRequest({ path })))).code).toBe('path-escape')
    }
    expect(readFileSync(outside, 'utf8')).toBe('secret\n')
    expect(existsSync(join(root, '.git'))).toBe(false)
  })

  it('refuses a stale preimage so a concurrent edit is never overwritten', async () => {
    writeFileSync(join(root, 'note.txt'), 'first\n')
    const { executor: tools } = executor()
    const stale = writeRequest({
      content: 'second\n',
      expectedDigest: digestOfText('before-everyone\n')
    })
    expect((await refused(tools.writeFile(stale))).code).toBe('preimage-mismatch')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('first\n')
  })

  it('refuses every operation once the chat was stopped', async () => {
    const { executor: tools } = executor({ active: () => false })
    expect((await refused(tools.writeFile(writeRequest()))).code).toBe('stopped')
    expect(existsSync(join(root, 'note.txt'))).toBe(false)
  })

  it('replays a proven write after a restart without writing again', async () => {
    const first = executor()
    await first.executor.writeFile(writeRequest())
    writeFileSync(join(root, 'note.txt'), 'edited by the owner since\n')
    const restarted = executor({ receipts: new PiDurableToolReceipts(receiptsDir) })
    const replay = await restarted.executor.writeFile(writeRequest())
    expect(replay.status).toBe('replayed')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('edited by the owner since\n')
  })

  it('cannot replay a write planned under another worker build', async () => {
    await executor().executor.writeFile(writeRequest())
    const upgraded = executor({ build: '0.2.0' })
    expect((await refused(upgraded.executor.writeFile(writeRequest()))).code).toBe(
      'operation-conflict'
    )
  })

  it('proves an applied write whose receipt was lost, and holds an unprovable one', async () => {
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const crashing = executor({
      receipts,
      onReceiptFailed: () => undefined
    })
    const original = receipts.recordApplied.bind(receipts)
    receipts.recordApplied = () => {
      throw new Error('disk full')
    }
    await crashing.executor.writeFile(writeRequest())
    receipts.recordApplied = original
    const restarted = executor({ receipts: new PiDurableToolReceipts(receiptsDir) })
    expect(await restarted.executor.receiptState('task-1')).toBe('applied')
    const healed = await restarted.executor.writeFile(writeRequest())
    expect(healed.status).toBe('replayed')

    const second = writeRequest({
      operationId: 'op-2',
      taskId: 'task-2',
      content: 'second write\n',
      expectedDigest: digestOfText('hello\n')
    })
    restarted.receipts.recordApplied = () => {
      throw new Error('disk full')
    }
    await restarted.executor.writeFile(second)
    writeFileSync(join(root, 'note.txt'), 'a third version\n')
    const stuck = executor({ receipts: new PiDurableToolReceipts(receiptsDir) })
    expect(await stuck.executor.receiptState('task-2')).toBe('unknown')
    expect((await refused(stuck.executor.writeFile(second))).code).toBe('outcome-unknown')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('a third version\n')
  })
})

describe('owner approval consumption', () => {
  function approvalsWith(receipts: PiDurableToolReceipts) {
    const lane = {
      apply: () => undefined,
      isRequestRow: () => false
    }
    // SAFETY: the stub implements only the lane methods consume() touches; the real lane is covered by session tests.
    return new PiDurableToolApprovals(lane as never, receipts, async () => undefined)
  }

  it('consumes an approval exactly once, by digest', () => {
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const approvals = approvalsWith(receipts)
    const digest = writeInputDigest({ path: 'note.txt', content: 'hello\n', expectedDigest: null })
    receipts.recordApproval('task-1', digest, true, Date.now() + 60_000, 'scope-a')
    expect(() => approvals.consume('task-1', digest, 'scope-b')).toThrow(/another workspace/)
    approvals.consume('task-1', digest, 'scope-a')
    expect(() => approvals.consume('task-1', digest, 'scope-a')).toThrow(PiDurableToolRefusal)
    const reloaded = approvalsWith(new PiDurableToolReceipts(receiptsDir))
    expect(() => reloaded.consume('task-1', digest, 'scope-a')).toThrow(PiDurableToolRefusal)
  })

  it('refuses denied, expired, withdrawn and missing approvals', () => {
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const approvals = approvalsWith(receipts)
    const digest = 'd'.repeat(64)
    expect(() => approvals.consume('task-1', digest, 'scope-a')).toThrow(PiDurableToolRefusal)
    receipts.recordApproval('task-1', digest, false, Date.now() + 60_000, 'scope-a')
    expect(() => approvals.consume('task-1', digest, 'scope-a')).toThrow(/refused/)
    receipts.recordApproval('task-2', digest, true, Date.now() - 1, 'scope-a')
    expect(() => approvals.consume('task-2', digest, 'scope-a')).toThrow(/expired/)
    receipts.recordApproval('task-3', digest, true, Date.now() + 60_000, 'scope-a')
    receipts.withdrawApprovals('task-3')
    expect(() => approvals.consume('task-3', digest, 'scope-a')).toThrow(/stopped/)
  })
})

describe('host verification verdict', () => {
  const item = (id: string, status: VerificationStatus): VerificationItem => ({
    id,
    title: id,
    kind: 'tests',
    status,
    reason: null,
    evidence: []
  })

  const checklist = (
    items: VerificationItem[],
    claim?: VerificationChecklist['claim']
  ): VerificationChecklist => ({
    version: 1,
    revision: 'r1',
    input: { kind: 'git-worktree', id: null },
    checkedAt: 1,
    impact: 'known',
    requirements: { coverage: 'none', revision: null },
    items,
    omitted: 0,
    openCount: items.filter((entry) => entry.status !== 'passed').length,
    ...(claim ? { claim } : {})
  })

  it('certifies only a pass on the present inputs', () => {
    expect(durableVerificationVerdict(checklist([item('unit', 'passed')]), 'rev', 1).status).toBe(
      'passed'
    )
    expect(durableVerificationVerdict(null, null, null).status).toBe('unavailable')
  })

  it('blocks on a failed or contradicted item and waits on pending ones', () => {
    expect(durableVerificationVerdict(checklist([item('unit', 'failed')]), 'rev', 1)).toMatchObject(
      { status: 'failed', failures: [{ id: 'unit' }] }
    )
    expect(durableVerificationVerdict(checklist([item('unit', 'pending')]), 'rev', 1).status).toBe(
      'pending'
    )
    const contradicted = checklist([item('unit', 'passed')], {
      id: 'turn:1',
      reported: [],
      observed: [],
      trace: { state: 'recorded', evidence: [] },
      warnings: [{ item: 'unit', kind: 'contradicted', reported: [], observed: [], verified: [] }],
      later: []
    })
    expect(durableVerificationVerdict(contradicted, 'rev', 0).status).toBe('failed')
  })
})

describe('approval-bound writes under race and revocation', () => {
  function approvingExecutor(
    receipts: PiDurableToolReceipts,
    options: { resolvePath?: (workspaceId: string) => Promise<string> } = {}
  ) {
    return executor({
      receipts,
      resolvePath: options.resolvePath,
      consumeApproval: (request, scopeKey) => {
        const record = receipts.approval(request.taskId, request.inputDigest)
        if (!record?.allow || record.scopeKey !== scopeKey || record.consumed || record.withdrawn) {
          throw new PiDurableToolRefusal(
            'approval-required',
            'This edit has no owner approval, so it did not run.'
          )
        }
        receipts.consumeApproval(request.taskId, request.inputDigest)
      }
    })
  }

  function approve(
    receipts: PiDurableToolReceipts,
    request: PiDurableWriteRequest,
    allow = true
  ): void {
    receipts.recordApproval(
      request.taskId,
      request.inputDigest,
      allow,
      Date.now() + 60_000,
      scopeKeyForRoot()
    )
  }

  it('refuses arguments changed after approval, and an approval for other arguments', async () => {
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const { executor: tools } = approvingExecutor(receipts)
    const approved = writeRequest({ content: 'approved\n' })
    approve(receipts, approved)
    const changed = { ...approved, content: 'changed\n' }
    expect((await refused(tools.writeFile(changed))).code).toBe('operation-conflict')
    const otherArgs = writeRequest({ content: 'changed\n' })
    expect((await refused(tools.writeFile(otherArgs))).code).toBe('approval-required')
    expect(existsSync(join(root, 'note.txt'))).toBe(false)
  })

  it('refuses when the scope moved between approval and write', async () => {
    const other = mkdtempSync(join(tmpdir(), 'pi-durable-tools-revoked-'))
    let current = root
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const pinned = approvingExecutor(receipts, { resolvePath: async () => current })
    await pinned.resolver.resolve()
    const approved = writeRequest()
    approve(receipts, approved)
    current = other
    expect((await refused(pinned.executor.writeFile(approved))).code).toBe('moved-root')
    expect(existsSync(join(other, 'note.txt'))).toBe(false)
    expect(receipts.approval(approved.taskId, approved.inputDigest)?.consumed).toBe(false)
    rmSync(other, { recursive: true, force: true })
  })

  it('loses to an intervening editor write without spending the approval', async () => {
    writeFileSync(join(root, 'note.txt'), 'v1\n')
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const { executor: tools } = approvingExecutor(receipts)
    const approved = writeRequest({
      content: 'v2\n',
      expectedDigest: digestOfText('v1\n')
    })
    approve(receipts, approved)
    writeFileSync(join(root, 'note.txt'), 'editor intervened\n')
    expect((await refused(tools.writeFile(approved))).code).toBe('preimage-mismatch')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('editor intervened\n')
    expect(receipts.approval(approved.taskId, approved.inputDigest)?.consumed).toBe(false)
    writeFileSync(join(root, 'note.txt'), 'v1\n')
    await tools.writeFile(approved)
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('v2\n')
    expect(receipts.approval(approved.taskId, approved.inputDigest)?.consumed).toBe(true)
  })

  it('never overwrites an existing file when no digest was approved', async () => {
    writeFileSync(join(root, 'note.txt'), 'already here\n')
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const { executor: tools } = approvingExecutor(receipts)
    const approved = writeRequest({ content: 'replacement\n' })
    approve(receipts, approved)
    expect((await refused(tools.writeFile(approved))).code).toBe('preimage-mismatch')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('already here\n')
  })

  it('preserves the mode of the file it replaces', async () => {
    const { chmodSync, statSync } = await import('node:fs')
    writeFileSync(join(root, 'note.txt'), 'v1\n')
    chmodSync(join(root, 'note.txt'), 0o600)
    const { executor: tools } = executor()
    await tools.writeFile(writeRequest({ content: 'v2\n', expectedDigest: digestOfText('v1\n') }))
    expect(statSync(join(root, 'note.txt')).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('v2\n')
  })
})

describe('strict certification', () => {
  const item = (id: string, status: VerificationStatus): VerificationItem => ({
    id,
    title: id,
    kind: 'tests',
    status,
    reason: null,
    evidence: []
  })
  const checklist = (items: VerificationItem[]): VerificationChecklist => ({
    version: 1,
    revision: 'r1',
    input: { kind: 'git-worktree', id: null },
    checkedAt: 1,
    impact: 'known',
    requirements: { coverage: 'none', revision: null },
    items,
    omitted: 0,
    openCount: items.filter((entry) => entry.status !== 'passed').length
  })

  it('does not certify stale, canceled, unavailable or unverified items beside a pass', () => {
    for (const status of ['stale', 'canceled', 'unavailable', 'unverified'] as const) {
      const verdict = durableVerificationVerdict(
        checklist([item('unit', 'passed'), item('other', status)]),
        'rev',
        1
      )
      expect(verdict.status).toBe('unavailable')
      expect(verdict.reason).toBe('not-certified')
    }
  })

  it('does not certify without a revision digest, and skips certify nothing alone', () => {
    expect(durableVerificationVerdict(checklist([item('unit', 'passed')]), null, 1).status).toBe(
      'unavailable'
    )
    expect(durableVerificationVerdict(checklist([item('unit', 'skipped')]), 'rev', 1).status).toBe(
      'unavailable'
    )
    expect(
      durableVerificationVerdict(
        checklist([item('unit', 'passed'), item('other', 'skipped')]),
        'rev',
        1
      ).status
    ).toBe('passed')
  })
})

describe('correction reservation against the shared budget', () => {
  const checklistWith = (status: VerificationStatus): VerificationChecklist => ({
    version: 1,
    revision: 'r1',
    input: { kind: 'git-worktree', id: null },
    checkedAt: 1,
    impact: 'known',
    requirements: { coverage: 'none', revision: null },
    items: [{ id: 'unit', title: 'unit', kind: 'tests', status, reason: null, evidence: [] }],
    omitted: 0,
    openCount: status === 'passed' ? 0 : 1
  })

  function sessionTools(options: {
    checklist: () => VerificationChecklist | null
    left: () => number | null
    decide: (run: unknown) => Promise<unknown>
    settled: string[]
    replies?: unknown[]
  }) {
    const reader = {
      current: async () => options.checklist(),
      files: async () => 'rev',
      decideCorrection: options.decide,
      settleCorrection: (operationId: string, state: string) => {
        options.settled.push(`${operationId}:${state}`)
      }
    }
    return new PiDurableSessionTools({
      tools: {
        resolveWorkspacePath: async () => root,
        pinnedPath: () => null,
        readCheckPlan: () => reader as never,
        correctionsLeft: () => options.left()
      },
      hostId: 'local',
      workspaceId: 'folder:chat-workspace',
      sessionId: 'session-1',
      directory: receiptsDir,
      toolBuild: 'test',
      // SAFETY: the stub implements only the lane surface the constructor touches; verify paths never publish through it.
      lane: { apply: () => undefined, isRequestRow: () => false } as never,
      isActive: () => true,
      request: async (_command, payload) => {
        options.replies?.push(payload)
        return null
      },
      noteVerification: () => undefined,
      noteChild: () => undefined,
      onToolFailure: () => undefined,
      turnId: () => 'turn-1'
    })
  }

  it('never reserves when the budget is unknown, and settles a reservation the worker took', async () => {
    const settled: string[] = []
    const replies: unknown[] = []
    let decideCalls = 0
    let status: VerificationStatus = 'failed'
    let left: number | null = null
    const tools = sessionTools({
      checklist: () => checklistWith(status),
      left: () => left,
      decide: async () => {
        decideCalls += 1
        return {
          action: 'correct',
          operationId: 'op-9',
          remaining: 0,
          message: 'fix',
          budget: { workMs: 1, costMicros: 1 }
        }
      },
      settled,
      replies
    })
    await tools.answer({
      type: 'tool-request',
      call: 'c1',
      kind: 'verify',
      requestKey: 'req-1'
    })
    expect(decideCalls).toBe(0)
    expect(replies[0]).toMatchObject({ ok: true, result: { correctionAllowed: false } })
    left = 1
    await tools.answer({ type: 'tool-request', call: 'c2', kind: 'verify', requestKey: 'req-1' })
    expect(decideCalls).toBe(1)
    expect(replies[1]).toMatchObject({
      ok: true,
      result: { correctionAllowed: true, correctionOperationId: 'op-9' }
    })
    status = 'passed'
    left = 0
    await tools.answer({
      type: 'tool-request',
      call: 'c3',
      kind: 'verify',
      requestKey: 'req-1',
      correctionsSpent: 1
    })
    expect(settled).toContain('op-9:started')
  })

  it('settles a reservation the worker never took as not-continued', async () => {
    const settled: string[] = []
    const tools = sessionTools({
      checklist: () => checklistWith('failed'),
      left: () => 1,
      decide: async () => ({
        action: 'correct',
        operationId: 'op-7',
        remaining: 0,
        message: 'fix',
        budget: { workMs: 1, costMicros: 1 }
      }),
      settled
    })
    await tools.answer({ type: 'tool-request', call: 'c1', kind: 'verify', requestKey: 'req-2' })
    tools.settlePendingCorrections()
    expect(settled).toEqual(['op-7:not-continued'])
  })
})

describe('revoked host scope', () => {
  it('refuses when the workspace grant is withdrawn after approval', async () => {
    let available = true
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const { executor: tools, resolver } = executor({
      receipts,
      resolvePath: async () => {
        if (!available) {
          throw new Error('workspace revoked')
        }
        return root
      },
      consumeApproval: (request, scopeKey) => {
        const record = receipts.approval(request.taskId, request.inputDigest)
        if (!record?.allow || record.scopeKey !== scopeKey || record.consumed) {
          throw new PiDurableToolRefusal('approval-required', 'No approval.')
        }
        receipts.consumeApproval(request.taskId, request.inputDigest)
      }
    })
    await resolver.resolve()
    const approved = writeRequest()
    receipts.recordApproval(
      approved.taskId,
      approved.inputDigest,
      true,
      Date.now() + 60_000,
      scopeKeyForRoot()
    )
    available = false
    expect((await refused(tools.writeFile(approved))).code).toBe('scope-unavailable')
    expect(existsSync(join(root, 'note.txt'))).toBe(false)
    expect(receipts.approval(approved.taskId, approved.inputDigest)?.consumed).toBe(false)
  })

  it('refuses when the workspace project grant changes', async () => {
    let projectKey: string | null = 'project-a'
    const resolver = new PiDurableToolScopeResolver(
      {
        hostId: 'local',
        resolveWorkspacePath: async () => root,
        projectKey: async () => projectKey
      },
      'folder:chat-workspace'
    )
    await resolver.resolve()
    projectKey = 'project-b'
    expect((await refused(resolver.resolve())).code).toBe('scope-unavailable')
    projectKey = null
    expect((await refused(resolver.resolve())).code).toBe('scope-unavailable')
  })
})

describe('no second correction claim across restart', () => {
  const failingChecklist: VerificationChecklist = {
    version: 1,
    revision: 'r1',
    input: { kind: 'git-worktree', id: null },
    checkedAt: 1,
    impact: 'known',
    requirements: { coverage: 'none', revision: null },
    items: [
      { id: 'unit', title: 'unit', kind: 'tests', status: 'failed', reason: null, evidence: [] }
    ],
    omitted: 0,
    openCount: 1
  }

  it('never reserves twice for one request, in this process or after a restart', async () => {
    const settled: string[] = []
    const replies: unknown[] = []
    let decideCalls = 0
    const makeTools = () =>
      new PiDurableSessionTools({
        tools: {
          resolveWorkspacePath: async () => root,
          pinnedPath: () => null,
          readCheckPlan: () =>
            ({
              current: async () => failingChecklist,
              files: async () => 'rev',
              decideCorrection: async () => {
                decideCalls += 1
                return {
                  action: 'correct',
                  operationId: `op-${decideCalls}`,
                  remaining: 0,
                  message: 'fix',
                  budget: { workMs: 1, costMicros: 1 }
                }
              },
              settleCorrection: (operationId: string, state: string) => {
                settled.push(`${operationId}:${state}`)
              }
            }) as never,
          correctionsLeft: () => 1
        },
        hostId: 'local',
        workspaceId: 'folder:chat-workspace',
        sessionId: 'session-1',
        directory: receiptsDir,
        toolBuild: 'test',
        // SAFETY: stub lane; verify paths never publish through it.
        lane: { apply: () => undefined, isRequestRow: () => false } as never,
        isActive: () => true,
        request: async (_command, payload) => {
          replies.push(payload)
          return null
        },
        noteVerification: () => undefined,
        noteChild: () => undefined,
        onToolFailure: () => undefined,
        turnId: () => 'turn-1'
      })
    const verify = (call: string, correctionsSpent: number) => ({
      type: 'tool-request' as const,
      call,
      kind: 'verify' as const,
      requestKey: 'req-1',
      correctionsSpent
    })
    const first = makeTools()
    await first.answer(verify('c1', 0))
    expect(decideCalls).toBe(1)
    expect(replies.at(-1)).toMatchObject({ result: { correctionAllowed: true } })
    // Redelivery after the correction: the worker already spent it, and the host reserved it.
    await first.answer(verify('c2', 1))
    expect(decideCalls).toBe(1)
    expect(replies.at(-1)).toMatchObject({ result: { correctionAllowed: false } })
    expect(settled).toContain('op-1:started')
    // Restart: a fresh host instance still refuses a second claim for the same request.
    const restarted = makeTools()
    await restarted.answer(verify('c3', 0))
    expect(decideCalls).toBe(1)
    expect(replies.at(-1)).toMatchObject({ result: { correctionAllowed: false } })
  })
})

describe('unestablished grant fails writes closed', () => {
  it('reads locally but refuses writes when no project grant can be established', async () => {
    writeFileSync(join(root, 'note.txt'), 'body\n')
    const resolver = new PiDurableToolScopeResolver(
      {
        hostId: 'local',
        resolveWorkspacePath: async () => root,
        projectKey: async () => null
      },
      'folder:chat-workspace'
    )
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const tools = new PiDurableToolExecutor({
      resolveScope: () => resolver.resolve(),
      receipts,
      isActive: () => true,
      toolBuild: 'test'
    })
    expect((await resolver.resolve()).grantEstablished).toBe(false)
    expect((await tools.readFile('note.txt')).content).toBe('body\n')
    expect((await refused(tools.writeFile(writeRequest({ content: 'new\n' })))).code).toBe(
      'scope-unavailable'
    )
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('body\n')
  })

  it('denies writes when the host supplies no grant callback at all', async () => {
    const resolver = new PiDurableToolScopeResolver(
      { hostId: 'local', resolveWorkspacePath: async () => root },
      'folder:chat-workspace'
    )
    expect((await resolver.resolve()).grantEstablished).toBe(false)
    const tools = new PiDurableToolExecutor({
      resolveScope: () => resolver.resolve(),
      receipts: new PiDurableToolReceipts(receiptsDir),
      isActive: () => true,
      toolBuild: 'test'
    })
    expect((await refused(tools.writeFile(writeRequest()))).code).toBe('scope-unavailable')
    expect(existsSync(join(root, 'note.txt'))).toBe(false)
  })
})

describe('stop and lost lease while a write awaits filesystem admission', () => {
  type Live = { active: boolean; token: object; project: string }
  function gatedExecutor(live: Live, onCall?: (call: number) => void) {
    const receipts = new PiDurableToolReceipts(receiptsDir)
    const resolver = new PiDurableToolScopeResolver(
      {
        hostId: 'local',
        resolveWorkspacePath: async () => root,
        projectKey: async () => live.project
      },
      'folder:chat-workspace'
    )
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    let calls = 0
    const tools = new PiDurableToolExecutor({
      resolveScope: async () => {
        calls += 1
        onCall?.(calls)
        if (calls === 1) {
          entered.resolve()
          await gate.promise
        }
        return resolver.resolve()
      },
      receipts,
      isActive: () => live.active,
      activityToken: () => live.token,
      toolBuild: 'test',
      consumeApproval: (request, scopeKey) => {
        const record = receipts.approval(request.taskId, request.inputDigest)
        const code = record?.consumed ? 'approval-consumed' : 'approval-required'
        if (!record?.allow || record.scopeKey !== scopeKey || record.withdrawn || record.consumed) {
          throw new PiDurableToolRefusal(code, 'No usable approval.')
        }
        receipts.consumeApproval(request.taskId, request.inputDigest)
      }
    })
    return { receipts, resolver, tools, gate, entered }
  }

  function approve(receipts: PiDurableToolReceipts, request: PiDurableWriteRequest): void {
    receipts.recordApproval(
      request.taskId,
      request.inputDigest,
      true,
      Date.now() + 60_000,
      scopeKeyForRoot()
    )
  }

  it('lands neither write when stop and revive happen while both await admission', async () => {
    writeFileSync(join(root, 'note.txt'), 'v1\n')
    const live = { active: true, token: {}, project: 'project:test' }
    const gated = gatedExecutor(live)
    await gated.resolver.resolve()
    const first = writeRequest({
      operationId: 'op-1',
      taskId: 'task-1',
      content: 'tool v2\n',
      expectedDigest: digestOfText('v1\n')
    })
    const second = writeRequest({
      operationId: 'op-2',
      taskId: 'task-2',
      content: 'tool v3\n',
      expectedDigest: digestOfText('tool v2\n')
    })
    approve(gated.receipts, first)
    approve(gated.receipts, second)
    const firstWrite = gated.tools.writeFile(first)
    await gated.entered.promise
    const secondWrite = gated.tools.writeFile(second)
    live.active = false
    live.token = {}
    live.active = true
    live.token = {}
    gated.gate.resolve()
    expect((await refused(firstWrite)).code).toBe('stopped')
    expect((await refused(secondWrite)).code).toBe('stopped')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('v1\n')
    expect(gated.receipts.stored('op-1')).toBeNull()
    expect(gated.receipts.stored('op-2')).toBeNull()
    expect(gated.receipts.approval(first.taskId, first.inputDigest)?.consumed).toBe(false)
    expect(gated.receipts.approval(second.taskId, second.inputDigest)?.consumed).toBe(false)
    const fresh = writeRequest({
      operationId: 'op-3',
      taskId: 'task-3',
      content: 'tool v4\n',
      expectedDigest: digestOfText('v1\n')
    })
    approve(gated.receipts, fresh)
    await gated.tools.writeFile(fresh)
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('tool v4\n')
  })

  it('lands neither write when the grant is lost while both await admission', async () => {
    writeFileSync(join(root, 'note.txt'), 'v1\n')
    const live = { active: true, token: {}, project: 'project:test' }
    const gated = gatedExecutor(live)
    await gated.resolver.resolve()
    const first = writeRequest({
      operationId: 'op-1',
      taskId: 'task-1',
      content: 'tool v2\n',
      expectedDigest: digestOfText('v1\n')
    })
    const second = writeRequest({
      operationId: 'op-2',
      taskId: 'task-2',
      content: 'tool v3\n',
      expectedDigest: digestOfText('tool v2\n')
    })
    approve(gated.receipts, first)
    approve(gated.receipts, second)
    const firstWrite = gated.tools.writeFile(first)
    await gated.entered.promise
    const secondWrite = gated.tools.writeFile(second)
    live.project = 'project:other'
    writeFileSync(join(root, 'note.txt'), 'editor intervened\n')
    gated.gate.resolve()
    expect((await refused(firstWrite)).code).toBe('scope-unavailable')
    expect((await refused(secondWrite)).code).toBe('scope-unavailable')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('editor intervened\n')
    expect(gated.receipts.stored('op-1')).toBeNull()
    expect(gated.receipts.stored('op-2')).toBeNull()
    expect(gated.receipts.approval(first.taskId, first.inputDigest)?.consumed).toBe(false)
    live.project = 'project:test'
    writeFileSync(join(root, 'note.txt'), 'v1\n')
    await gated.tools.writeFile(first)
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('tool v2\n')
    expect(gated.receipts.approval(first.taskId, first.inputDigest)?.consumed).toBe(true)
  })
  async function flipWrite(call: number, flip: (live: Live) => void) {
    writeFileSync(join(root, 'note.txt'), 'v1\n')
    const live: Live = { active: true, token: {}, project: 'project:test' }
    const gated = gatedExecutor(live, (entry) => (entry === call ? flip(live) : undefined))
    await gated.resolver.resolve()
    const request = writeRequest({ content: 'tool v2\n', expectedDigest: digestOfText('v1\n') })
    approve(gated.receipts, request)
    const pending = gated.tools.writeFile(request)
    await gated.entered.promise
    gated.gate.resolve()
    return { gated, live, request, pending }
  }

  it('refuses before consuming approval when the grant flips during the post-read recheck', async () => {
    const { gated, request, pending } = await flipWrite(
      2,
      (live) => (live.project = 'project:other')
    )
    expect((await refused(pending)).code).toBe('scope-unavailable')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('v1\n')
    expect(gated.receipts.approval(request.taskId, request.inputDigest)?.consumed).toBe(false)
    expect(gated.receipts.stored(request.operationId)).toBeNull()
  })

  it('refuses at the staging preflight when the grant flips during staging, settles failed and never replays', async () => {
    const { gated, live, request, pending } = await flipWrite(
      3,
      (live) => (live.project = 'project:other')
    )
    expect((await refused(pending)).code).toBe('scope-unavailable')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('v1\n')
    expect(readdirSync(root).filter((entry) => entry.endsWith('.tmp'))).toEqual([])
    expect(gated.receipts.approval(request.taskId, request.inputDigest)?.consumed).toBe(true)
    expect(gated.receipts.stored(request.operationId)?.state).toBe('failed')
    live.project = 'project:test'
    expect((await refused(gated.tools.writeFile(request))).code).toBe('approval-consumed')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('v1\n')
  })

  it('refuses at the staging preflight when the activity epoch flips during staging', async () => {
    const { gated, request, pending } = await flipWrite(3, (live) => (live.token = {}))
    expect((await refused(pending)).code).toBe('stopped')
    expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('v1\n')
    expect(readdirSync(root).filter((entry) => entry.endsWith('.tmp'))).toEqual([])
    expect(gated.receipts.approval(request.taskId, request.inputDigest)?.consumed).toBe(true)
    expect(gated.receipts.stored(request.operationId)?.state).toBe('failed')
  })
})

describe('production tool deps wiring', () => {
  it('reads the owning host project identity and reports revocation as null', async () => {
    const { piDurableSessionToolDeps } = await import('./durable-runtime-registration')
    let project: { key: string } | null = { key: 'project:alpha' }
    const context = {
      deps: {
        resolveWorkspacePath: async () => root,
        resolveWorkspaceProject: async () => project
      },
      store: { getRecord: () => null },
      host: () => null
    }
    // SAFETY: only the fields piDurableSessionToolDeps reads are stubbed.
    const deps = piDurableSessionToolDeps(context as never, 'quirky.pi-durable')
    expect(await deps.projectKey?.('folder:chat-workspace')).toBe('project:alpha')
    project = null
    expect(await deps.projectKey?.('folder:chat-workspace')).toBeNull()
    project = { key: 'project:beta' }
    expect(await deps.projectKey?.('folder:chat-workspace')).toBe('project:beta')
  })

  it('fails closed when the host supplies no project resolver', async () => {
    const { piDurableSessionToolDeps } = await import('./durable-runtime-registration')
    const context = {
      deps: { resolveWorkspacePath: async () => root },
      store: { getRecord: () => null },
      host: () => null
    }
    // SAFETY: only the fields piDurableSessionToolDeps reads are stubbed.
    const deps = piDurableSessionToolDeps(context as never, 'quirky.pi-durable')
    expect(await deps.projectKey?.('folder:chat-workspace')).toBeNull()
  })
})

describe('tools declaration against older workers', () => {
  it('stays dormant on the unknown-command answer and still declares on a new worker', async () => {
    const { declarePiDurableTools } = await import('./durable-session-tools')
    const { JsonlRpcResponseError } = await import('../jsonl-rpc/peer')
    await expect(
      declarePiDurableTools(async () => {
        throw new JsonlRpcResponseError('tools-ready', 'Unknown command: tools-ready')
      })
    ).resolves.toBe(false)
    await expect(declarePiDurableTools(async () => ({}))).resolves.toBe(true)
  })

  it('never swallows a real start failure', async () => {
    const { declarePiDurableTools } = await import('./durable-session-tools')
    await expect(
      declarePiDurableTools(async () => {
        throw new Error('worker pipe broke')
      })
    ).rejects.toThrow('worker pipe broke')
  })
})
