import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { revealMobileSourceControlSessionDiff } from './reveal-mobile-source-control-session-diff'

type Options = Parameters<typeof revealMobileSourceControlSessionDiff>[0]

function fileTab(id: string, fields: Record<string, unknown> = {}) {
  return { id, type: 'file', relativePath: 'src/target.ts', ...fields }
}

function diffTab(id: string, diffSource = 'staged', relativePath = 'src/target.ts') {
  return fileTab(id, { mode: 'diff', diffSource, relativePath })
}

const tabs = (...list: unknown[]) => rpcOk({ tabs: list })
const activated = (activeTabId: string) => rpcOk({ activeTabId })

function reveal(client: Options['client'], overrides: Partial<Options> = {}) {
  return revealMobileSourceControlSessionDiff({
    client,
    worktreeId: 'worktree-1',
    relativePath: 'src/target.ts',
    tabMode: 'diff',
    staged: true,
    ...overrides
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('revealMobileSourceControlSessionDiff', () => {
  it('activates the requested file when its diff tab is already open', async () => {
    const client = rpcTestClient([
      rpcOk({
        activeTabId: 'agent-tab',
        tabs: [
          { id: 'agent-tab', type: 'terminal' },
          diffTab('other-diff', 'staged', 'src/other.ts'),
          diffTab('target-diff')
        ]
      }),
      activated('target-diff')
    ])

    await expect(reveal(client)).resolves.toBe('revealed')
    expect(client.sendRequest).toHaveBeenNthCalledWith(2, 'session.tabs.activate', {
      worktree: 'id:worktree-1',
      tabId: 'target-diff',
      notifyClients: false,
      navigation: 'caller',
      intent: 'user'
    })
  })

  it.each<[string, ReturnType<typeof tabs>[], Partial<Options>, string]>([
    [
      'selects the staged diff when both versions of a file are open',
      [tabs(diffTab('unstaged-diff', 'unstaged'), diffTab('staged-diff'))],
      {},
      'staged-diff'
    ],
    [
      'waits for the requested diff source instead of activating the other one',
      [tabs(diffTab('unstaged-diff', 'unstaged')), tabs(diffTab('staged-diff'))],
      {},
      'staged-diff'
    ],
    [
      'activates a legacy edit tab when opening a diff falls back to files.open',
      [tabs(diffTab('stale-diff'), fileTab('target-edit'))],
      { tabMode: 'edit' },
      'target-edit'
    ]
  ])('%s', async (_name, snapshots, overrides, tabId) => {
    vi.useFakeTimers()
    const client = rpcTestClient([...snapshots, activated(tabId)])

    const revealing = reveal(client, overrides)
    await vi.advanceTimersByTimeAsync(300)

    await expect(revealing).resolves.toBe('revealed')
    expect(client.sendRequest).toHaveBeenLastCalledWith(
      'session.tabs.activate',
      expect.objectContaining({ tabId })
    )
  })

  it('retries until the opened diff appears in the session snapshot', async () => {
    vi.useFakeTimers()
    const client = rpcTestClient([
      tabs({ id: 'agent-tab', type: 'terminal' }),
      tabs(diffTab('target-diff')),
      activated('target-diff')
    ])

    const revealing = reveal(client)
    await vi.advanceTimersByTimeAsync(300)

    await expect(revealing).resolves.toBe('revealed')
    expect(client.sendRequest).toHaveBeenCalledTimes(3)
  })

  it('delegates to the mounted session when the dock callback is available', async () => {
    const client = rpcTestClient([])
    const onOpenedFileDiff = vi.fn()

    await expect(reveal(client, { onOpenedFileDiff })).resolves.toBe('revealed')

    expect(onOpenedFileDiff).toHaveBeenCalledWith('src/target.ts')
    expect(client.sendRequest).not.toHaveBeenCalled()
  })

  it('cancels route-owned polling after the source-control screen unmounts', async () => {
    let current = true
    const client = rpcTestClient(() => {
      current = false
      return tabs()
    })

    await expect(reveal(client, { isCurrent: () => current })).resolves.toBe('cancelled')
    expect(client.sendRequest).toHaveBeenCalledOnce()
  })
})
