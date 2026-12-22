import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => {
  // Annotated rather than asserted: the literal alone narrows to 'android' and the cases reassign it.
  const platform: { os: 'ios' | 'android' } = { os: 'android' }
  const remove = vi.fn()
  return {
    platform,
    remove,
    addEventListener: vi.fn((_event: string, _handler: () => boolean) => ({ remove }))
  }
})

vi.mock('react-native', () => ({
  BackHandler: {
    addEventListener: (event: string, handler: () => boolean) =>
      native.addEventListener(event, handler)
  },
  get Platform() {
    return { OS: native.platform.os }
  }
}))

import { mountTree } from '../test-support/mounted-react'
import { useShellPageBack } from './use-shell-page-back'

type ScreenProps = {
  claimed?: boolean
  sendBack?: () => boolean
  setOptions?: (options: { gestureEnabled: boolean }) => void
}

const deliver = () => true
const ignoreOptions = () => {}

function Screen({ claimed = true, sendBack = deliver, setOptions = ignoreOptions }: ScreenProps) {
  useShellPageBack({ claimed, sendBack, setOptions, isFocused: () => true })
  return null
}

function render(props: ScreenProps) {
  const tree = mountTree(createElement(Screen, props))
  return (next: ScreenProps) => act(() => tree.update(createElement(Screen, next)))
}

beforeEach(() => {
  native.platform.os = 'android'
  native.addEventListener.mockClear()
  native.remove.mockClear()
})

// Without a live claim nothing is registered, so the navigator pops as it always did.
describe('the shell taking the device Back key for a page that claimed it', () => {
  const pressBack = () => native.addEventListener.mock.calls[0]?.[1]?.()

  it('registers nothing while the page holds nothing', () => {
    render({ claimed: false })
    expect(native.addEventListener).not.toHaveBeenCalled()
  })

  it('intercepts the hardware key on Android while the claim is live', () => {
    const sendBack = vi.fn(() => true)
    render({ sendBack })
    expect(native.addEventListener).toHaveBeenCalledTimes(1)
    expect(native.addEventListener.mock.calls[0]?.[0]).toBe('hardwareBackPress')
    expect(pressBack()).toBe(true)
    expect(sendBack).toHaveBeenCalledTimes(1)
  })

  // A key that does nothing is the failure this lane exists to remove.
  it('lets a press it could not deliver fall through to the navigator', () => {
    render({ sendBack: () => false })
    expect(pressBack()).toBe(false)
  })

  it('gives the key back when the claim drops', () => {
    const update = render({})
    expect(native.remove).not.toHaveBeenCalled()
    update({ claimed: false })
    expect(native.remove).toHaveBeenCalledTimes(1)
  })

  it('registers once across a rebuilt sender, so the page beneath does not churn it', () => {
    const update = render({ sendBack: () => true })
    update({ sendBack: () => true })
    expect(native.addEventListener).toHaveBeenCalledTimes(1)
    expect(native.remove).not.toHaveBeenCalled()
  })

  it('reaches for no hardware key on iOS, which has none', () => {
    native.platform.os = 'ios'
    render({})
    expect(native.addEventListener).not.toHaveBeenCalled()
  })

  // A swipe-back over an open sheet would leave the screen with the sheet still on it.
  it('takes the stack swipe away on iOS while the claim is live, and restores it after', () => {
    native.platform.os = 'ios'
    const setOptions = vi.fn()
    const update = render({ setOptions })
    expect(setOptions).toHaveBeenCalledWith({ gestureEnabled: false })
    update({ claimed: false, setOptions })
    expect(setOptions).toHaveBeenLastCalledWith({ gestureEnabled: true })
  })

  it('writes no gesture option on Android, where the stack has no swipe to take', () => {
    const setOptions = vi.fn()
    render({ setOptions })
    expect(setOptions).not.toHaveBeenCalled()
  })
})
