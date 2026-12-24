import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = await vi.hoisted(async () => {
  const { createGitHubIpcMocks } = await import('./github-ipc-module-mocks')
  return createGitHubIpcMocks()
})

vi.mock('electron', () => mocks.electron)
vi.mock('../github/client', () => mocks.client)
vi.mock('../github/pr-refresh-coordinator', () => mocks.prRefresh)
vi.mock('./ui', () => mocks.ui)

import { registerGitHubHandlers } from './github'
import { createGitHubIpcHarness } from './github-ipc-test-harness'

const { getAllWebContents: getAllWebContentsMock } = mocks.electron.webContents
const { sendToTrustedUIRenderer: sendToTrustedUIRendererMock } = mocks.ui

describe('registerGitHubHandlers', () => {
  const harness = createGitHubIpcHarness(mocks)
  const { handlers, store, stats } = harness

  beforeEach(harness.reset)

  it('targets mutation notifications without broadcasting to 100 browser guests', async () => {
    const guestSends = Array.from({ length: 100 }, () => vi.fn())
    getAllWebContentsMock.mockReturnValue(
      guestSends.map((send, index) => ({
        id: index + 100,
        isDestroyed: () => false,
        send
      }))
    )
    registerGitHubHandlers(store as never, stats as never)

    const result = await handlers['gh:notifyWorkItemMutated'](
      { sender: { id: 1 } },
      {
        repoPath: '/home/runtime/repo',
        repoId: 'repo-1',
        type: 'pr',
        number: 42
      }
    )

    expect(result).toBe(true)
    expect(sendToTrustedUIRendererMock).toHaveBeenCalledOnce()
    expect(sendToTrustedUIRendererMock).toHaveBeenCalledWith(
      'gh:workItemMutated',
      {
        repoPath: '/workspace/repo',
        repoId: 'repo-1',
        type: 'pr',
        number: 42
      },
      1
    )
    expect(getAllWebContentsMock).not.toHaveBeenCalled()
    expect(guestSends.reduce((total, send) => total + send.mock.calls.length, 0)).toBe(0)
  })

  it('targets mutation notifications with resolved repo id when called by repo path', async () => {
    registerGitHubHandlers(store as never, stats as never)

    const result = await handlers['gh:notifyWorkItemMutated'](
      { sender: { id: 1 } },
      {
        repoPath: '/workspace/repo',
        type: 'issue',
        number: 7
      }
    )

    expect(result).toBe(true)
    expect(sendToTrustedUIRendererMock).toHaveBeenCalledWith(
      'gh:workItemMutated',
      {
        repoPath: '/workspace/repo',
        repoId: 'repo-1',
        type: 'issue',
        number: 7
      },
      1
    )
  })

  it.each([
    ['an unknown repository path', { repoPath: '/workspace/other' }],
    ['an unknown repository id', { repoPath: '/workspace/repo', repoId: 'repo-unknown' }]
  ])('refuses a mutation notification for %s', (_label, repoArgs) => {
    registerGitHubHandlers(store as never, stats as never)
    const args = { ...repoArgs, type: 'pr', number: 7 }

    if ('repoId' in repoArgs) {
      expect(handlers['gh:notifyWorkItemMutated']({ sender: { id: 1 } }, args)).toBe(false)
    } else {
      expect(() => handlers['gh:notifyWorkItemMutated']({ sender: { id: 1 } }, args)).toThrow(
        'Access denied: unknown repository path'
      )
    }
    expect(sendToTrustedUIRendererMock).not.toHaveBeenCalled()
  })
})
