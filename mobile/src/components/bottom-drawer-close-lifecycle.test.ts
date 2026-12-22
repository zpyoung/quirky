import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { BottomDrawer } from './BottomDrawer'

vi.mock('./mounted-bottom-drawer', () => ({
  MountedBottomDrawer: 'MountedBottomDrawer'
}))

// A fresh onClose every render, as an inline caller makes one.
function drawer(visible: boolean, onAfterClose: () => void) {
  const props = {
    visible,
    onClose: vi.fn(),
    onAfterClose,
    children: createElement('DrawerContent')
  }
  return createElement(BottomDrawer, props)
}

function update(renderer: ReactTestRenderer, visible: boolean, onAfterClose: () => void): void {
  act(() => renderer.update(drawer(visible, onAfterClose)))
}

function mountedDrawer(renderer: ReactTestRenderer) {
  return renderer.root.find((node) => String(node.type) === 'MountedBottomDrawer')
}

describe('BottomDrawer close lifecycle', () => {
  it('keeps close stable and delivers the latest action once after unmount', () => {
    const firstAfterClose = vi.fn()
    const latestAfterClose = vi.fn(() => {
      expect(renderer.toJSON()).toBeNull()
    })
    const renderer = mountTree(drawer(true, firstAfterClose))
    const initialOnHidden = mountedDrawer(renderer).props.onHidden

    update(renderer, false, firstAfterClose)
    const closingOnHidden = mountedDrawer(renderer).props.onHidden
    update(renderer, false, latestAfterClose)
    const rerenderedOnHidden = mountedDrawer(renderer).props.onHidden

    expect(closingOnHidden).toBe(initialOnHidden)
    expect(rerenderedOnHidden).toBe(initialOnHidden)

    act(() => {
      rerenderedOnHidden()
      rerenderedOnHidden()
    })
    act(() => {
      rerenderedOnHidden()
    })

    expect(firstAfterClose).not.toHaveBeenCalled()
    expect(latestAfterClose).toHaveBeenCalledTimes(1)
    expect(renderer.toJSON()).toBeNull()
  })

  // The hide finished and the drawer reopened before the scheduled JS callback ran; that late
  // callback used to latch, so the next close never unmounted and its invisible Modal ate taps.
  it('a hide that lands after a reopen does not swallow the next close', () => {
    const onAfterClose = vi.fn()
    const renderer = mountTree(drawer(true, onAfterClose))
    const lateOnHidden = mountedDrawer(renderer).props.onHidden
    update(renderer, false, onAfterClose)
    update(renderer, true, onAfterClose)

    act(() => lateOnHidden())
    expect(mountedDrawer(renderer).props.visible).toBe(true)
    expect(onAfterClose).not.toHaveBeenCalled()

    update(renderer, false, onAfterClose)
    act(() => mountedDrawer(renderer).props.onHidden())
    expect(renderer.toJSON()).toBeNull()
    expect(onAfterClose).toHaveBeenCalledTimes(1)
  })
})
