import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetPtyRendererDeliveryClaimsForTest,
  acquireHiddenRendererPtyDeliveryClaim,
  declareRendererPtyDeliveryVisible,
  releaseRendererPtyVisibilityClaim,
  setRendererPtyVisibilityClaim
} from './pty-renderer-delivery-claims'

const PTY_ID = 'workspace@@pty-1'

describe('renderer PTY delivery claims', () => {
  const setHiddenRendererPty = vi.fn()
  const setRendererPtyVisible = vi.fn()

  beforeEach(() => {
    _resetPtyRendererDeliveryClaimsForTest()
    setHiddenRendererPty.mockReset()
    setRendererPtyVisible.mockReset()
    ;(globalThis as { window: Window }).window = {
      api: { pty: { setHiddenRendererPty, setRendererPtyVisible } }
    } as unknown as Window
  })

  it('keeps a PTY hidden across an overlapping pane-to-watcher handoff', () => {
    const releasePane = acquireHiddenRendererPtyDeliveryClaim(PTY_ID, true)
    const releaseWatcher = acquireHiddenRendererPtyDeliveryClaim(PTY_ID)

    expect(setHiddenRendererPty).toHaveBeenCalledTimes(1)
    expect(setHiddenRendererPty).toHaveBeenLastCalledWith(PTY_ID, true, true)

    releasePane()
    expect(setHiddenRendererPty).toHaveBeenLastCalledWith(PTY_ID, true)

    declareRendererPtyDeliveryVisible(PTY_ID)
    expect(setHiddenRendererPty).toHaveBeenCalledTimes(2)

    releaseWatcher()
    expect(setHiddenRendererPty).toHaveBeenLastCalledWith(PTY_ID, false)
    expect(setHiddenRendererPty).toHaveBeenCalledTimes(3)
  })

  it('enables retention when a mounted hidden pane takes over from a watcher', () => {
    const releaseWatcher = acquireHiddenRendererPtyDeliveryClaim(PTY_ID)
    const releasePane = acquireHiddenRendererPtyDeliveryClaim(PTY_ID, true)
    releaseWatcher()

    expect(setHiddenRendererPty.mock.calls).toEqual([
      [PTY_ID, true],
      [PTY_ID, true, true]
    ])

    releasePane()
    expect(setHiddenRendererPty).toHaveBeenLastCalledWith(PTY_ID, false)
  })

  it('does not let a retiring visible pane hide its replacement', () => {
    const oldPane = {}
    const newPane = {}
    setRendererPtyVisibilityClaim(oldPane, PTY_ID, true)
    setRendererPtyVisibilityClaim(newPane, PTY_ID, true)

    expect(setRendererPtyVisible).toHaveBeenCalledTimes(1)
    releaseRendererPtyVisibilityClaim(oldPane)
    expect(setRendererPtyVisible).toHaveBeenCalledTimes(1)

    releaseRendererPtyVisibilityClaim(newPane)
    expect(setRendererPtyVisible).toHaveBeenLastCalledWith(PTY_ID, false)
    expect(setRendererPtyVisible).toHaveBeenCalledTimes(2)
  })

  it('reports a never-visible mounted pane as known hidden', () => {
    setRendererPtyVisibilityClaim({}, PTY_ID, false)
    expect(setRendererPtyVisible).toHaveBeenCalledWith(PTY_ID, false)
  })
})
