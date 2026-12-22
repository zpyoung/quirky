import { act, type ReactTestRenderer } from 'react-test-renderer'
import { createElement } from 'react'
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

import { BottomDrawer } from './BottomDrawer'
import { BottomDrawerModalHost } from './bottom-drawer-modal-host'

type Layers = { detail: boolean; form: boolean }

const closeDetail = vi.fn()
const closeForm = vi.fn()

// Mirrors the Tasks surface: the Create Workspace form renders before the issue detail and is
// raised over it by zIndex, both inside one host.
function tasksSheets({ detail, form }: Layers) {
  return (
    <BottomDrawerModalHost>
      <BottomDrawer visible={form} onClose={closeForm} zIndex={1100}>
        {createElement('Sheet', { name: 'form' })}
      </BottomDrawer>
      <BottomDrawer visible={detail} onClose={closeDetail}>
        {createElement('Sheet', { name: 'detail' })}
      </BottomDrawer>
    </BottomDrawerModalHost>
  )
}

let rendered: ReactTestRenderer | null = null

function show(layers: Layers): void {
  if (rendered) {
    act(() => rendered?.update(tasksSheets(layers)))
  } else {
    rendered = mountTree(tasksSheets(layers))
  }
}

function nativeModals() {
  return rendered?.root.findAll((node) => String(node.type) === 'Modal') ?? []
}

function sheetsInModal(): string[] {
  return nativeModals().flatMap((modal) =>
    modal.findAll((node) => String(node.type) === 'Sheet').map((sheet) => String(sheet.props.name))
  )
}

function pressAndroidBack(): void {
  act(() => nativeModals()[0]?.props.onRequestClose())
  finishDrawerAnimations()
}

describe('BottomDrawerModalHost without a caller-owned visible', () => {
  afterEach(() => {
    rendered = null
    resetDrawerAnimations()
    closeDetail.mockReset()
    closeForm.mockReset()
  })

  // #21003: iOS refuses a native modal presented over a sibling one, so the form opened from an
  // issue detail never appeared. Both sheets must live in the single native Modal.
  it('opens a sheet over another inside the one native Modal', () => {
    show({ detail: true, form: false })
    finishDrawerAnimations()
    show({ detail: true, form: true })

    expect(nativeModals()).toHaveLength(1)
    expect(sheetsInModal().sort()).toEqual(['detail', 'form'])
  })

  it('keeps the Modal through the last close animation, then leaves none to swallow taps', () => {
    show({ detail: true, form: true })
    finishDrawerAnimations()

    show({ detail: true, form: false })
    finishDrawerAnimations()
    expect(sheetsInModal()).toEqual(['detail'])

    show({ detail: false, form: false })
    expect(sheetsInModal()).toEqual(['detail'])
    finishDrawerAnimations()
    expect(nativeModals()).toHaveLength(0)
  })

  it('hands Back to the sheet on top, then to the one under it', () => {
    show({ detail: true, form: false })
    finishDrawerAnimations()
    show({ detail: true, form: true })
    finishDrawerAnimations()

    pressAndroidBack()
    expect(closeForm).toHaveBeenCalledTimes(1)
    expect(closeDetail).not.toHaveBeenCalled()

    show({ detail: true, form: false })
    finishDrawerAnimations()
    pressAndroidBack()
    expect(closeDetail).toHaveBeenCalledTimes(1)
  })
})
