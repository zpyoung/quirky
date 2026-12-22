import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { drawerAnimations, resetDrawerAnimations } from './bottom-drawer-reanimated.test-fixture'

type Keyboard = {
  /** What `currentSoftKeyboardHeight()` answers: a keyboard already up when the sheet opens. */
  current: number
  show: ((height: number, duration: number) => void) | null
  hide: ((duration: number) => void) | null
}

const harness = vi.hoisted((): Keyboard => ({ current: 0, show: null, hide: null }))

vi.mock('../platform/keyboard-occlusion', () => ({
  currentSoftKeyboardHeight: () => harness.current,
  subscribeSoftKeyboard: (
    show: (height: number, duration: number) => void,
    hide: (duration: number) => void
  ) => {
    harness.show = show
    harness.hide = hide
    return () => {
      harness.show = null
      harness.hide = null
    }
  }
}))
vi.mock('../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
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

function sheet(fillAvailable: boolean) {
  return (
    <MountedBottomDrawer
      visible
      fillAvailable={fillAvailable}
      onClose={() => {}}
      onHidden={() => {}}
    >
      {null}
    </MountedBottomDrawer>
  )
}

function keyboardShows(height: number, duration: number): void {
  act(() => harness.show?.(height, duration))
}

function keyboardHides(duration: number): void {
  act(() => harness.hide?.(duration))
}

function marginBottom(renderer: ReactTestRenderer): unknown {
  const node = renderer.root.find((candidate) => candidate.props.testID === 'bottom-drawer-sheet')
  const style: unknown[] = [node.props.style].flat(Infinity)
  return Object.assign({}, ...style.filter((entry) => typeof entry === 'object' && entry !== null))
    .marginBottom
}

describe('the drawer riding the keyboard seam', () => {
  afterEach(() => {
    harness.current = 0
    resetDrawerAnimations()
  })

  it('docks a fill sheet on a keyboard already up when it opens', () => {
    harness.current = 300
    const renderer = mountTree(sheet(true))
    expect(marginBottom(renderer)).toBe(300)
  })

  it('does not seed a content-sized sheet from a keyboard already up', () => {
    harness.current = 300
    mountTree(sheet(false))
    expect(drawerAnimations.writes).not.toContain(300)
    // It still rides the keyboard's next event.
    keyboardShows(310, 0)
    expect(drawerAnimations.timings).toContainEqual({ to: 310, duration: 250 })
  })

  it('lifts with the event duration and drops back when the keyboard hides', () => {
    const renderer = mountTree(sheet(true))
    keyboardShows(280, 120)
    expect(marginBottom(renderer)).toBe(280)
    expect(drawerAnimations.timings).toContainEqual({ to: 280, duration: 120 })
    keyboardHides(0)
    expect(marginBottom(renderer)).toBe(0)
    // An event without a duration still animates.
    expect(drawerAnimations.timings).toContainEqual({ to: 0, duration: 250 })
  })

  it('unsubscribes on unmount', () => {
    const renderer = mountTree(sheet(true))
    expect(harness.show).not.toBeNull()
    act(() => renderer.unmount())
    expect(harness.show).toBeNull()
  })
})
