import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import {
  finishDrawerAnimations,
  resetDrawerAnimations
} from './bottom-drawer-reanimated.test-fixture'

vi.mock('../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../platform/keyboard-occlusion', () => ({
  currentSoftKeyboardHeight: () => 0,
  subscribeSoftKeyboard: () => () => {}
}))
vi.mock('react-native', async () => {
  const stubs = await import('../test-support/native-module-stubs')
  return stubs.reactNativeStub({
    Platform: stubs.platformStub('android'),
    useWindowDimensions: () => ({ width: 412, height: 900 })
  })
})
vi.mock('react-native-safe-area-context', async () =>
  (await import('../test-support/native-module-stubs')).safeAreaStub({ top: 24 })
)
vi.mock('react-native-reanimated', async () =>
  (await import('./bottom-drawer-reanimated.test-fixture')).drawerReanimatedStub()
)

import { MountedBottomDrawer } from './mounted-bottom-drawer'

function drawer(visible: boolean, onClose: () => void, onHidden: () => void) {
  return (
    <MountedBottomDrawer visible={visible} onClose={onClose} onHidden={onHidden}>
      {null}
    </MountedBottomDrawer>
  )
}

function pressAndroidBack(renderer: ReactTestRenderer): void {
  act(() => renderer.root.find((node) => String(node.type) === 'Modal').props.onRequestClose())
}

describe('bottom drawer close request while hiding', () => {
  afterEach(() => {
    resetDrawerAnimations()
  })

  it('still closes an open drawer on Android Back', () => {
    const onClose = vi.fn()
    const renderer = mountTree(drawer(true, onClose, vi.fn()))
    finishDrawerAnimations()

    pressAndroidBack(renderer)
    finishDrawerAnimations()

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // A Back press inside the hide animation used to restart it, so onHidden never fired
  // and the drawer's invisible Modal stayed up, swallowing every tap on the screen.
  it('lets the hide finish when Back is pressed mid-close', () => {
    const onClose = vi.fn()
    const onHidden = vi.fn()
    const renderer = mountTree(drawer(true, onClose, onHidden))
    finishDrawerAnimations()
    act(() => renderer.update(drawer(false, onClose, onHidden)))

    pressAndroidBack(renderer)
    finishDrawerAnimations()

    expect(onHidden).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })
})
