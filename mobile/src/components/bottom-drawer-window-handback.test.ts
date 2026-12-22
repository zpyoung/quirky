import { createElement, useEffect } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { drawerAnimations, resetDrawerAnimations } from './bottom-drawer-reanimated.test-fixture'

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    useWindowDimensions: () => ({ width: 440, height: 956 })
  })
)
vi.mock('react-native-safe-area-context', async () =>
  (await import('../test-support/native-module-stubs')).safeAreaStub({ top: 62, bottom: 34 })
)
vi.mock('react-native-reanimated', async () =>
  (await import('./bottom-drawer-reanimated.test-fixture')).drawerReanimatedStub()
)

import { MountedBottomDrawer } from './mounted-bottom-drawer'

const noop = () => {}

// Counts mounts of the sheet's CONTENT, so a test can tell an ordinary re-render
// apart from the subtree rebuild the fix relies on to repaint a stale native view.
const sheetBodyMounts = { count: 0 }
function SheetBody() {
  useEffect(() => {
    sheetBodyMounts.count += 1
  }, [])
  return null
}

function drawer(interactive: boolean) {
  const props = {
    visible: true,
    interactive,
    onClose: noop,
    onHidden: noop,
    children: createElement(SheetBody)
  }
  return createElement(MountedBottomDrawer, props)
}

function update(renderer: ReactTestRenderer, interactive: boolean): void {
  act(() => renderer.update(drawer(interactive)))
}

const enterTimings = () => drawerAnimations.timings.filter((call) => call.to === 1).length

// A sheet pinned under a fill picker must be repainted when it takes the window back.
describe('bottom drawer window hand-back', () => {
  afterEach(() => {
    resetDrawerAnimations()
    sheetBodyMounts.count = 0
  })

  it('re-asserts the enter transform when a pinned sheet takes the window back', () => {
    const renderer = mountTree(drawer(true))
    update(renderer, false)
    const beforeHandback = enterTimings()

    update(renderer, true)

    expect(enterTimings()).toBe(beforeHandback + 1)
  })

  // Only a fresh native view repaints, so this counts content mounts rather than prop changes.
  it('rebuilds the sheet subtree when it takes the window back', () => {
    const renderer = mountTree(drawer(true))
    update(renderer, false)
    const mountsWhilePinned = sheetBodyMounts.count
    expect(mountsWhilePinned).toBe(1)

    update(renderer, true)

    expect(sheetBodyMounts.count).toBe(2)
  })

  it('does not re-assert or rebuild while the sheet stays pinned', () => {
    const renderer = mountTree(drawer(true))
    update(renderer, false)
    const pinned = enterTimings()

    update(renderer, false)

    expect(enterTimings()).toBe(pinned)
    expect(sheetBodyMounts.count).toBe(1)
  })
})
