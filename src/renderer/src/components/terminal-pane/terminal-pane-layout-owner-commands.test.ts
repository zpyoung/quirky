import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { equalizeTerminalPanes } from './terminal-pane-layout-owner-commands'
import {
  _resetLayoutFramePositionForTests,
  beginLayoutFramePositions,
  endLayoutFramePositions
} from '@/runtime/layout-frame-position'

const mocks = vi.hoisted(
  (): {
    callRuntimeRpc: ReturnType<typeof vi.fn>
    ownerEnvironmentId: string | null
  } => ({
    callRuntimeRpc: vi.fn(),
    ownerEnvironmentId: null
  })
)

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/lib/resolve-owner', () => ({
  runtimeEnvironmentIdUnlessTwin: () => mocks.ownerEnvironmentId
}))

describe('equalizeTerminalPanes', () => {
  beforeEach(() => {
    mocks.callRuntimeRpc.mockReset()
    mocks.ownerEnvironmentId = null
    _resetLayoutFramePositionForTests()
  })

  function manager() {
    const equalizePaneSizes = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: equalize calls only equalizePaneSizes.
    return { equalizePaneSizes } as unknown as PaneManager & {
      equalizePaneSizes: typeof equalizePaneSizes
    }
  }

  it('equalizes at once, without asking main, where a paired server owns the workspace', () => {
    mocks.ownerEnvironmentId = 'env-1'
    const current = manager()
    const then = vi.fn()

    equalizeTerminalPanes(
      { worktreeId: 'worktree-1', tabId: 'tab-1', getManager: () => current },
      then
    )

    expect(current.equalizePaneSizes).toHaveBeenCalledOnce()
    expect(then).toHaveBeenCalledWith(current)
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('leaves the sizes to main’s frame, then focuses', async () => {
    beginLayoutFramePositions()
    mocks.callRuntimeRpc.mockResolvedValue({ ok: true, result: {} })
    const current = manager()
    const then = vi.fn()

    equalizeTerminalPanes(
      { worktreeId: 'worktree-1', tabId: 'tab-1', getManager: () => current },
      then
    )

    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'layout.apply', {
      command: { type: 'equalizePanes', tabId: 'tab-1', workspace: 'worktree-1' }
    })
    await vi.waitFor(() => expect(then).toHaveBeenCalledWith(current))
    expect(current.equalizePaneSizes).not.toHaveBeenCalled()
  })

  it('equalizes itself when no frame is coming', async () => {
    beginLayoutFramePositions()
    endLayoutFramePositions()
    mocks.callRuntimeRpc.mockResolvedValue({ ok: true, result: {} })
    const current = manager()
    const then = vi.fn()

    equalizeTerminalPanes(
      { worktreeId: 'worktree-1', tabId: 'tab-1', getManager: () => current },
      then
    )

    await vi.waitFor(() => expect(then).toHaveBeenCalledWith(current))
    expect(current.equalizePaneSizes).toHaveBeenCalledOnce()
  })
})
