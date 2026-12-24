import { beforeEach, expect, it, vi } from 'vitest'
import { preparePendingSplitClose } from './pending-split-close-test-fixture'
import type { sendLayoutCommandToOwner } from '@/runtime/layout-owner-command'

const mocks = vi.hoisted(() => ({
  commitTerminalSurfaceClose: vi.fn(),
  sendLayoutCommandToOwner: vi.fn<typeof sendLayoutCommandToOwner>()
}))
vi.mock('@/runtime/layout-owner-command', () => ({
  sendLayoutCommandToOwner: mocks.sendLayoutCommandToOwner
}))
vi.mock('@/store/terminals/terminal-surface-close-intent', () => ({
  commitTerminalSurfaceClose: mocks.commitTerminalSurfaceClose
}))

const LEAF = '11111111-1111-4111-8111-111111111111'

beforeEach(() => {
  mocks.commitTerminalSurfaceClose.mockReset()
  mocks.sendLayoutCommandToOwner.mockReset()
  mocks.sendLayoutCommandToOwner.mockReturnValue(true)
})

it('closes the pane at once where a paired server owns the workspace', async () => {
  mocks.sendLayoutCommandToOwner.mockReturnValue(false)
  const p = await preparePendingSplitClose()

  p.actions.executeClosePane(1, 'user')

  expect(mocks.commitTerminalSurfaceClose).toHaveBeenCalledWith('workspace', {
    kind: 'pane',
    tabId: 'tab-parent',
    leafId: LEAF
  })
  expect(p.transports.has(1)).toBe(false)
})

it('removes the pane only once main’s frame drops it', async () => {
  const p = await preparePendingSplitClose()
  const intents = await import('@/runtime/layout-owner-pane-intents')
  ;(await import('@/runtime/layout-frame-position')).noteLayoutFramePosition(1)

  p.actions.executeClosePane(1, 'user')

  expect(mocks.sendLayoutCommandToOwner).toHaveBeenCalledWith(
    'workspace',
    { type: 'closePane', tabId: 'tab-parent', leafId: LEAF },
    {
      apply: expect.any(Function),
      asToday: expect.any(Function),
      refused: expect.any(Function)
    }
  )
  mocks.sendLayoutCommandToOwner.mock.calls[0]?.[2].apply({})
  expect(p.transports.has(1)).toBe(true)

  // The frame without the pane finds the window's close and runs it.
  expect(intents.takePaneCloseIntent('tab-parent', LEAF)).toBe('user')
  p.actions.closePaneLocally(1, LEAF, 'user')

  expect(p.transports.has(1)).toBe(false)
  expect(mocks.commitTerminalSurfaceClose).not.toHaveBeenCalled()
})

it('closes the pane itself when main closed it and no frame is coming', async () => {
  const p = await preparePendingSplitClose()
  ;(await import('@/runtime/layout-frame-position')).endLayoutFramePositions()

  p.actions.executeClosePane(1, 'user')
  mocks.sendLayoutCommandToOwner.mock.calls[0]?.[2].apply({})

  expect(p.transports.has(1)).toBe(false)
  expect(mocks.commitTerminalSurfaceClose).not.toHaveBeenCalled()
})

it('closes the pane itself when main holds no such pane, so no frame drops it', async () => {
  const p = await preparePendingSplitClose()
  ;(await import('@/runtime/layout-frame-position')).noteLayoutFramePosition(1)

  p.actions.executeClosePane(1, 'user')
  mocks.sendLayoutCommandToOwner.mock.calls[0]?.[2].apply({ alreadyClosed: true })

  const intents = await import('@/runtime/layout-owner-pane-intents')
  expect(intents.takePaneCloseIntent('tab-parent', LEAF)).toBeNull()
  expect(p.transports.has(1)).toBe(false)
  expect(mocks.commitTerminalSurfaceClose).not.toHaveBeenCalled()
})

it('closes as today, forgetting its close, when main lacks the pane', async () => {
  const p = await preparePendingSplitClose()

  p.actions.executeClosePane(1, 'user')
  mocks.sendLayoutCommandToOwner.mock.calls[0]?.[2].asToday()

  const intents = await import('@/runtime/layout-owner-pane-intents')
  expect(intents.takePaneCloseIntent('tab-parent', LEAF)).toBeNull()
  expect(mocks.commitTerminalSurfaceClose).toHaveBeenCalledOnce()
  expect(p.transports.has(1)).toBe(false)
})

it('closes the tab when main refuses a second close as the last pane', async () => {
  const p = await preparePendingSplitClose()
  p.actions.executeClosePane(1, 'user')
  p.actions.executeClosePane(2, 'user')
  const [first, second] = mocks.sendLayoutCommandToOwner.mock.calls.map(([, , on]) => on)

  // Main took pane 1; its frame is still on the way when main refuses pane 2 as its last.
  ;(await import('@/runtime/layout-frame-position')).noteLayoutFramePosition(1)
  first?.apply({})
  second?.refused?.('last_pane')

  expect(p.controller.onCloseTab).toHaveBeenCalledOnce()
})

it('leaves an unmounted tab alone when main refuses its last pane', async () => {
  const p = await preparePendingSplitClose()
  p.actions.executeClosePane(1, 'user')
  p.controller.managerRef.current = null

  mocks.sendLayoutCommandToOwner.mock.calls[0]?.[2].refused?.('last_pane')

  expect(p.controller.onCloseTab).not.toHaveBeenCalled()
})

it('closes as today when main calls it the last pane but the window has more', async () => {
  const p = await preparePendingSplitClose()
  p.actions.executeClosePane(1, 'user')

  mocks.sendLayoutCommandToOwner.mock.calls[0]?.[2].refused?.('last_pane')

  expect(p.controller.onCloseTab).not.toHaveBeenCalled()
  expect(mocks.commitTerminalSurfaceClose).toHaveBeenCalledOnce()
  expect(p.transports.has(1)).toBe(false)
})
