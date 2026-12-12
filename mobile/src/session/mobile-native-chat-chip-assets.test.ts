import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { createMobileNativeChatChipAssets } from './mobile-native-chat-chip-assets'
import type { MobileNativeChatChipOpeners } from './mobile-native-chat-controller-contract'

describe('createMobileNativeChatChipAssets', () => {
  const sendRequest = vi.fn()
  const client: RpcClient = {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  const ok = (result: unknown): RpcResponse => ({ id: 'r', ok: true, result })
  const refused = (message = 'not found'): RpcResponse => ({
    id: 'r',
    ok: false,
    error: { code: 'not_found', message }
  })
  const calls = (method: string) => sendRequest.mock.calls.filter(([name]) => name === method)
  const paramsOf = (method: string) => calls(method).map(([, params]) => params)
  const fieldOf = (params: unknown, key: string): unknown =>
    params !== null && typeof params === 'object' && key in params
      ? Reflect.get(params, key)
      : undefined
  const prDetails = (number: number, type: 'pr' | 'issue' = 'pr') => ({
    item: { id: `item-${number}`, type, number, state: 'open', title: 'Ship it' },
    body: '',
    comments: []
  })
  const readyCommit = (oid: string) => ({ summary: { status: 'ready', commitOid: oid } })
  const FULL_OID = '411a6511d1aa11bb22cc33dd44ee55ff66778899'
  type ChipReplies = Record<string, (params: unknown) => RpcResponse>
  function route(replies: ChipReplies): void {
    sendRequest.mockImplementation(async (method: string, params: unknown) => {
      const reply = replies[method]
      if (!reply) {
        throw new Error(`unexpected lookup ${method}`)
      }
      return reply(params)
    })
  }
  function validReplies(overrides: ChipReplies = {}): ChipReplies {
    return {
      'issues.summary': () => ok({ perProject: [{ prefix: 'QRK' }] }),
      'issues.get': (params) => ok({ issue: { id: fieldOf(params, 'id') } }),
      'github.workItemDetails': (params) => ok(prDetails(Number(fieldOf(params, 'number')))),
      'git.commitCompare': () => ok(readyCommit(FULL_OID)),
      ...overrides
    }
  }
  function chipOpeners() {
    return { issue: vi.fn(), pr: vi.fn(), commit: vi.fn() }
  }
  function assetsFor(worktreeId: string, openers: MobileNativeChatChipOpeners) {
    return createMobileNativeChatChipAssets({ client, worktreeId, openers })
  }

  beforeEach(() => {
    sendRequest.mockReset()
  })
  it('resolves a verified issue, pull request and commit and opens each with the host answer', async () => {
    route(validReplies({ 'git.commitCompare': () => ok(readyCommit(FULL_OID.toUpperCase())) }))
    const openers = chipOpeners()
    const assets = assetsFor('wt-1', openers)
    const found = await assets.resolveChips([
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' }
    ])
    expect(found).toEqual({ 'issue:QRK-38': true, 'pr:770': true, 'commit:411a6511d1': true })
    expect(paramsOf('issues.summary')).toEqual([{ target: { workspace: 'worktree:wt-1' } }])
    expect(paramsOf('issues.get')).toEqual([
      { id: 'QRK-38', target: { workspace: 'worktree:wt-1' } }
    ])
    expect(paramsOf('github.workItemDetails')).toEqual([
      { repo: 'id:wt-1', number: 770, type: 'pr' }
    ])
    expect(paramsOf('git.commitCompare')).toEqual([{ worktree: 'id:wt-1', commitId: '411a6511d1' }])
    assets.openChip({ kind: 'issue', key: 'QRK-38' })
    expect(openers.issue).toHaveBeenCalledWith({ kind: 'issue', id: 'QRK-38' })
    assets.openChip({ kind: 'pr', number: 770 })
    expect(openers.pr).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'pr',
        number: 770,
        item: expect.objectContaining({
          item: expect.objectContaining({
            id: 'item-770',
            type: 'pr',
            number: 770,
            state: 'open',
            title: 'Ship it'
          })
        })
      })
    )
    assets.openChip({ kind: 'commit', rev: '411a6511d1' })
    expect(openers.commit).toHaveBeenCalledWith({
      kind: 'commit',
      rev: '411a6511d1',
      oid: FULL_OID
    })
  })
  it("looks up only issue keys carrying the workspace's prefix, and asks for prefixes once", async () => {
    route(validReplies())
    const assets = assetsFor('wt-1', chipOpeners())
    const found = await assets.resolveChips([
      { kind: 'issue', key: 'UTF-8' },
      { kind: 'issue', key: 'QRK-38' }
    ])
    expect(found).toEqual({ 'issue:UTF-8': false, 'issue:QRK-38': true })
    expect(paramsOf('issues.get')).toEqual([
      { id: 'QRK-38', target: { workspace: 'worktree:wt-1' } }
    ])
    await assets.resolveChips([{ kind: 'issue', key: 'QRK-39' }])
    expect(calls('issues.summary')).toHaveLength(1)
  })

  it('looks up every issue key when the host cannot name its prefixes, and asks again next batch', async () => {
    route(
      validReplies({
        'issues.summary': () => refused('no summary'),
        'issues.get': () => refused('no such issue')
      })
    )
    const assets = assetsFor('wt-1', chipOpeners())
    await expect(assets.resolveChips([{ kind: 'issue', key: 'UTF-8' }])).resolves.toEqual({
      'issue:UTF-8': false
    })
    await expect(assets.resolveChips([{ kind: 'issue', key: 'UTF-8' }])).resolves.toEqual({
      'issue:UTF-8': false
    })
    expect(calls('issues.summary')).toHaveLength(2)
    expect(calls('issues.get')).toHaveLength(2)
  })
  it('keeps ambiguous and wrong-scope answers as text and opens none of them', async () => {
    route(
      validReplies({
        'issues.get': () => ok({ issue: { id: 'QRK-39' } }),
        'github.workItemDetails': (params) =>
          ok(fieldOf(params, 'number') === 770 ? prDetails(770, 'issue') : prDetails(770)),
        'git.commitCompare': (params) => {
          const rev = fieldOf(params, 'commitId')
          if (rev === 'abc1234') {
            return ok({ summary: { status: 'invalid-commit' } })
          }
          if (rev === 'def5678') {
            return ok({ summary: { status: 'ready' } })
          }
          return ok(readyCommit(FULL_OID))
        }
      })
    )
    const openers = chipOpeners()
    const assets = assetsFor('wt-1', openers)
    const targets = [
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'pr', number: 771 },
      { kind: 'commit', rev: 'abc1234' },
      { kind: 'commit', rev: 'def5678' },
      { kind: 'commit', rev: '999a6511' }
    ] as const
    const found = await assets.resolveChips(targets)
    expect(found).toEqual({
      'issue:QRK-38': false,
      'pr:770': false,
      'pr:771': false,
      'commit:abc1234': false,
      'commit:def5678': false,
      'commit:999a6511': false
    })
    for (const target of targets) {
      assets.openChip(target)
    }
    expect(openers.issue).not.toHaveBeenCalled()
    expect(openers.pr).not.toHaveBeenCalled()
    expect(openers.commit).not.toHaveBeenCalled()
  })
  it('keeps refused and failed lookups as text without opening them', async () => {
    route(
      validReplies({
        'issues.get': () => refused('no such issue'),
        'github.workItemDetails': () => {
          throw new Error('timed out')
        },
        'git.commitCompare': () => refused('no such commit')
      })
    )
    const openers = chipOpeners()
    const assets = assetsFor('wt-1', openers)
    const found = await assets.resolveChips([
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' },
      { kind: 'path', path: 'docs/a.ts' }
    ])
    expect(found).toEqual({
      'issue:QRK-38': false,
      'pr:770': false,
      'commit:411a6511d1': false,
      'path:docs/a.ts': false
    })
    assets.openChip({ kind: 'issue', key: 'QRK-38' })
    assets.openChip({ kind: 'pr', number: 770 })
    assets.openChip({ kind: 'commit', rev: '411a6511d1' })
    expect(openers.issue).not.toHaveBeenCalled()
    expect(openers.pr).not.toHaveBeenCalled()
    expect(openers.commit).not.toHaveBeenCalled()
  })

  it('resolves nothing of a kind with no opener and does not ask the host for it', async () => {
    route(validReplies())
    const targets = [
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' }
    ] as const
    await expect(assetsFor('wt-1', {}).resolveChips(targets)).resolves.toEqual({
      'issue:QRK-38': false,
      'pr:770': false,
      'commit:411a6511d1': false
    })
    expect(sendRequest).not.toHaveBeenCalled()
    const openers = chipOpeners()
    const issueOnly = createMobileNativeChatChipAssets({
      client,
      worktreeId: 'wt-1',
      openers: { issue: openers.issue }
    })
    await expect(issueOnly.resolveChips(targets)).resolves.toEqual({
      'issue:QRK-38': true,
      'pr:770': false,
      'commit:411a6511d1': false
    })
    expect(calls('github.workItemDetails')).toEqual([])
    expect(calls('git.commitCompare')).toEqual([])
  })
  it('resolves issues in a folder workspace but never its pull request or commit mentions', async () => {
    route(validReplies())
    const assets = assetsFor('folder:notes', chipOpeners())
    const found = await assets.resolveChips([
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' }
    ])
    expect(found).toEqual({ 'issue:QRK-38': true, 'pr:770': false, 'commit:411a6511d1': false })
    expect(paramsOf('issues.get')).toEqual([
      { id: 'QRK-38', target: { workspace: 'folder:notes' } }
    ])
    expect(calls('github.workItemDetails')).toEqual([])
    expect(calls('git.commitCompare')).toEqual([])
  })
  it("keeps one workspace's verified chips out of another scope's assets", async () => {
    const otherOid = '411a6511d1ffffffffffffffffffffffffffffff01'
    route(
      validReplies({
        'git.commitCompare': (params) =>
          ok(readyCommit(fieldOf(params, 'worktree') === 'id:wt-2' ? otherOid : FULL_OID))
      })
    )
    const first = chipOpeners()
    const second = chipOpeners()
    const firstAssets = assetsFor('wt-1', first)
    const secondAssets = assetsFor('wt-2', second)
    const targets = [
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' }
    ] as const
    await firstAssets.resolveChips(targets)
    for (const target of targets) {
      secondAssets.openChip(target)
    }
    expect(second.issue).not.toHaveBeenCalled()
    expect(second.pr).not.toHaveBeenCalled()
    expect(second.commit).not.toHaveBeenCalled()
    await secondAssets.resolveChips(targets)
    secondAssets.openChip({ kind: 'commit', rev: '411a6511d1' })
    expect(second.commit).toHaveBeenCalledWith({
      kind: 'commit',
      rev: '411a6511d1',
      oid: otherOid
    })
    firstAssets.openChip({ kind: 'commit', rev: '411a6511d1' })
    expect(first.commit).toHaveBeenCalledWith({
      kind: 'commit',
      rev: '411a6511d1',
      oid: FULL_OID
    })
  })

  it('resolves at most one batch of 24 lookups', async () => {
    route(validReplies())
    const assets = assetsFor('wt-1', chipOpeners())
    const targets = Array.from({ length: 25 }, (_unused, index) => ({
      kind: 'issue' as const,
      key: `QRK-${38 + index}`
    }))
    const found = await assets.resolveChips(targets)
    expect(found['issue:QRK-61']).toBe(true)
    expect(found['issue:QRK-62']).toBe(false)
    expect(calls('issues.get')).toHaveLength(24)
  })
})
