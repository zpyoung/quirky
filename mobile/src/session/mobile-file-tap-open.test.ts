import { describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { openMobileFileTap, type OpenMobileFileTapOptions } from './mobile-file-tap-open'

type Tab = { id: string; relativePath: string }
type Activation = ReturnType<OpenMobileFileTapOptions<Tab>['getActivationState']>

const openedTab: Tab = { id: 'tab-2', relativePath: 'src/index.ts' }
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function resolution(target: Record<string, unknown> & { absolutePath: string }, worktree = 'wt-1') {
  return rpcOk({
    worktree,
    relativePath: target.relativePath ?? null,
    absolutePath: target.absolutePath,
    exists: true,
    isDirectory: false,
    openTarget: target
  })
}

function worktreeFile(
  relativePath = 'src/index.ts',
  absolutePath = `/repo/${relativePath}`,
  { provider = 'local', worktree = 'wt-1' } = {}
) {
  return resolution({ kind: 'worktree-file', provider, relativePath, absolutePath }, worktree)
}

const artifact = () =>
  resolution({
    kind: 'absolute-file',
    provider: 'local',
    absolutePath: '/tmp/result.json',
    grantId: 'grant-1'
  })

function tap(
  replies: Parameters<typeof rpcTestClient>[0],
  overrides: Partial<OpenMobileFileTapOptions<Tab>> = {},
  activation: () => Partial<Activation> = () => ({})
) {
  const client = rpcTestClient(replies)
  const spies = {
    pushPreviewRoute: vi.fn(),
    openBrowser: vi.fn(),
    triggerOpenFeedback: vi.fn(),
    fetchSessionTabs: vi.fn(async () => {}),
    switchSessionTab: vi.fn(),
    scheduleDelayedAction: vi.fn(),
    onOpenFailed: vi.fn()
  }
  openMobileFileTap<Tab>({
    client,
    hostId: 'host-1',
    worktreeId: 'wt-1',
    pathText: 'src/index.ts',
    line: null,
    column: null,
    getSessionTabs: () => [],
    getActiveSessionTabId: () => null,
    getActivationState: (activated) => ({
      activated,
      activationSeq: 1,
      latestActivationSeq: 1,
      sourceTerminalHandle: 'terminal-1',
      activeTerminalHandle: 'terminal-1',
      activeTabType: 'terminal',
      ...activation()
    }),
    ...spies,
    ...overrides
  })
  const methods = () => client.sendRequest.mock.calls.map(([method]) => method)
  return { client, methods, ...spies }
}

const previewRoute = (params: Record<string, unknown>) => ({
  pathname: '/h/[hostId]/files/preview/[worktreeId]',
  params: expect.objectContaining({ hostId: 'host-1', ...params })
})

describe('openMobileFileTap', () => {
  it('opens absolute terminal artifacts through the grant-backed preview route', async () => {
    const run = tap([artifact()], {
      pathText: '/tmp/result.json',
      terminalHandle: 'terminal-1',
      line: 12,
      column: 3
    })
    await settle()

    expect(run.client.sendRequest).toHaveBeenCalledWith(
      'files.resolveTerminalPath',
      {
        worktree: 'id:wt-1',
        pathText: '/tmp/result.json',
        terminal: 'terminal-1',
        crossWorkspace: true
      },
      { timeoutMs: 10_000 }
    )
    expect(run.pushPreviewRoute).toHaveBeenCalledWith(
      previewRoute({
        worktreeId: 'wt-1',
        source: 'terminalArtifact',
        absolutePath: '/tmp/result.json',
        grantId: 'grant-1',
        pathText: '/tmp/result.json',
        terminal: 'terminal-1',
        line: '12',
        column: '3'
      })
    )
    expect(run.triggerOpenFeedback).toHaveBeenCalledTimes(1)
    expect(run.methods()).not.toContain('files.open')
  })

  it('preserves the worktree-contained files.open flow', async () => {
    const run = tap([worktreeFile(), rpcOk({ opened: true })], {
      getSessionTabs: () => [openedTab],
      getActiveSessionTabId: () => 'terminal-tab',
      scheduleDelayedAction: (callback) => callback()
    })
    await settle()

    expect(run.client.sendRequest).toHaveBeenCalledWith(
      'files.open',
      { worktree: 'id:wt-1', relativePath: 'src/index.ts' },
      { timeoutMs: 15_000 }
    )
    expect(run.switchSessionTab).toHaveBeenCalledWith(openedTab)
  })

  it('opens a sibling terminal path through the resolved owning worktree', async () => {
    const run = tap(
      [worktreeFile('docs/readme.md', '/repo-b/docs/readme.md', { worktree: 'wt-2' })],
      { pathText: '/repo-b/docs/readme.md' }
    )
    await settle()

    expect(run.pushPreviewRoute).toHaveBeenCalledWith(
      previewRoute({ worktreeId: 'wt-2', source: 'worktree', relativePath: 'docs/readme.md' })
    )
    expect(run.methods()).not.toContain('files.open')
  })

  it('opens worktree-contained line references through the preview route', async () => {
    const run = tap([worktreeFile()], {
      worktreeName: 'Quirky',
      pathText: 'src/index.ts:120:7',
      line: 120,
      column: 7
    })
    await settle()

    expect(run.pushPreviewRoute).toHaveBeenCalledWith(
      previewRoute({
        worktreeId: 'wt-1',
        source: 'worktree',
        relativePath: 'src/index.ts',
        line: '120',
        column: '7',
        worktreeName: 'Quirky'
      })
    )
    expect(run.triggerOpenFeedback).toHaveBeenCalledTimes(1)
    expect(run.methods()).not.toContain('files.open')
  })

  it('encodes worktree HTML paths before opening a browser tab', async () => {
    const run = tap([worktreeFile('public/report #1?.html')], {
      pathText: 'public/report #1?.html'
    })
    await settle()

    expect(run.openBrowser).toHaveBeenCalledWith('file:///repo/public/report%20%231%3F.html')
    expect(run.methods()).not.toContain('files.open')
  })

  it('passes the terminal cwd when resolving relative taps', async () => {
    const run = tap([worktreeFile(), rpcOk({ opened: true })], {
      pathText: 'index.ts',
      terminalHandle: 'term-1',
      cwd: '/repo/src'
    })
    await settle()

    expect(run.client.sendRequest).toHaveBeenCalledWith(
      'files.resolveTerminalPath',
      {
        worktree: 'id:wt-1',
        pathText: 'index.ts',
        terminal: 'term-1',
        cwd: '/repo/src',
        crossWorkspace: true
      },
      { timeoutMs: 10_000 }
    )
  })

  it('does not open SSH worktree HTML paths as local browser file URLs', async () => {
    const run = tap(
      [
        worktreeFile('report.html', '/home/me/repo/report.html', { provider: 'ssh' }),
        rpcOk({ opened: true })
      ],
      { pathText: 'report.html' }
    )
    await settle()

    expect(run.openBrowser).not.toHaveBeenCalled()
    expect(run.client.sendRequest).toHaveBeenCalledWith(
      'files.open',
      { worktree: 'id:wt-1', relativePath: 'report.html' },
      { timeoutMs: 15_000 }
    )
  })

  it('does not navigate an absolute artifact after the user leaves the source terminal', async () => {
    const reply = deferredPromise<RpcResponse>()
    let activeTerminalHandle = 'terminal-1'
    const run = tap(
      () => reply.promise,
      { pathText: '/tmp/result.json', terminalHandle: 'terminal-1' },
      () => ({ activeTerminalHandle })
    )

    activeTerminalHandle = 'terminal-2'
    reply.resolve(artifact())
    await settle()

    expect(run.pushPreviewRoute).not.toHaveBeenCalled()
  })

  it('reports a failed files.open through onOpenFailed', async () => {
    const run = tap([worktreeFile(), rpcFail('nope')])
    await settle()

    expect(run.onOpenFailed).toHaveBeenCalledTimes(1)
  })

  it('reports an unsupported file when files.open declines it', async () => {
    const run = tap(
      [
        worktreeFile('dist/app.zip'),
        rpcOk({ worktree: 'wt-1', relativePath: 'dist/app.zip', kind: 'binary', opened: false })
      ],
      { pathText: 'dist/app.zip' }
    )
    await settle()

    expect(run.onOpenFailed).toHaveBeenCalledTimes(1)
    expect(run.scheduleDelayedAction).not.toHaveBeenCalled()
  })

  it('does not report a stale failure after a newer tap supersedes it', async () => {
    const missing = rpcOk({
      worktree: 'wt-1',
      relativePath: null,
      absolutePath: null,
      exists: false,
      isDirectory: false
    })
    const run = tap([missing], { pathText: 'gone/missing.ts' }, () => ({ latestActivationSeq: 2 }))
    await settle()

    expect(run.onOpenFailed).not.toHaveBeenCalled()
  })

  it('does not report a failure when the user left the source tab mid-resolve', async () => {
    const run = tap([worktreeFile()], {}, () => ({ activeTerminalHandle: 'terminal-2' }))
    await settle()

    expect(run.onOpenFailed).not.toHaveBeenCalled()
  })

  it('does not activate a worktree file tab after a newer tap supersedes it', async () => {
    const callbacks: (() => void)[] = []
    const run = tap(
      [worktreeFile(), rpcOk({ opened: true })],
      {
        getSessionTabs: () => [openedTab],
        getActiveSessionTabId: () => 'terminal-tab',
        scheduleDelayedAction: (callback) => callbacks.push(callback)
      },
      () => ({ latestActivationSeq: 2 })
    )
    await settle()
    callbacks.forEach((callback) => callback())
    await settle()

    expect(run.switchSessionTab).not.toHaveBeenCalled()
  })

  async function tapOnHostWithNoDesktopWindow(options: { leaveDuringOpen: boolean }) {
    let latestActivationSeq = 1
    const run = tap(
      (method) => {
        if (method !== 'files.open') {
          return worktreeFile()
        }
        if (options.leaveDuringOpen) {
          latestActivationSeq = 2
        }
        return rpcFail('renderer_unavailable', 'runtime_error')
      },
      { worktreeName: 'api', getActiveSessionTabId: () => 'terminal-tab' },
      () => ({ latestActivationSeq })
    )
    await settle()

    expect(run.client.sendRequest).toHaveBeenCalledWith(
      'files.open',
      { worktree: 'id:wt-1', relativePath: 'src/index.ts' },
      { timeoutMs: 15_000 }
    )
    expect(run.onOpenFailed).not.toHaveBeenCalled()
    return run.pushPreviewRoute
  }

  it('previews a tapped worktree file when the host has no desktop window', async () => {
    const pushPreviewRoute = await tapOnHostWithNoDesktopWindow({ leaveDuringOpen: false })

    expect(pushPreviewRoute).toHaveBeenCalledWith(
      previewRoute({
        worktreeId: 'wt-1',
        source: 'worktree',
        relativePath: 'src/index.ts',
        worktreeName: 'api'
      })
    )
  })

  it('does not push the preview once the user has moved on during the open call', async () => {
    const pushPreviewRoute = await tapOnHostWithNoDesktopWindow({ leaveDuringOpen: true })

    expect(pushPreviewRoute).not.toHaveBeenCalled()
  })
})
