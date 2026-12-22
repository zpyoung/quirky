// @vitest-environment happy-dom
import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard,
  useKeyboardOcclusion,
  useSoftKeyboard,
  publishShellKeyboardSource
} from './keyboard-occlusion.web'
import { mountHookAsync } from '../test-support/mounted-react'

/** The browser's own object, as much of it as this file reads: a target that resizes and scrolls. */
class FakeVisualViewport extends EventTarget {
  height: number
  offsetTop = 0
  /** Optional as the browser's is: older WebViews do not implement it. */
  scale: number | undefined = 1
  readonly counts = { resize: 0, scroll: 0 }

  constructor(height: number) {
    super()
    this.height = height
  }

  override addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type === 'resize' || type === 'scroll') {
      this.counts[type] += 1
    }
    super.addEventListener(type, listener)
  }

  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type === 'resize' || type === 'scroll') {
      this.counts[type] -= 1
    }
    super.removeEventListener(type, listener)
  }

  /** The keyboard opening: the layout viewport keeps its size and this one shrinks. */
  resizeTo(height: number, offsetTop = 0): void {
    this.height = height
    this.offsetTop = offsetTop
    this.dispatchEvent(new Event('resize'))
  }

  /** Pinch zoom: the visual viewport shrinks by the scale factor with no keyboard anywhere. */
  zoomTo(scale: number): void {
    this.scale = scale
    this.height = LAYOUT_HEIGHT / scale
    this.offsetTop = 0
    this.dispatchEvent(new Event('resize'))
  }

  scrollTo(offsetTop: number): void {
    this.offsetTop = offsetTop
    this.dispatchEvent(new Event('scroll'))
  }
}

const LAYOUT_HEIGHT = 800
let viewport: FakeVisualViewport | null = null

const occlusion = () => mountHookAsync(() => useKeyboardOcclusion(), undefined)

/** A sheet's subscription, writing down each event it is handed. */
function sheet() {
  const calls: string[] = []
  const unsubscribe = subscribeSoftKeyboard(
    (height, duration) => calls.push(`show ${height} ${duration}`),
    (duration) => calls.push(`hide ${duration}`)
  )
  return { calls, unsubscribe }
}

async function resize(height: number, offsetTop = 0): Promise<void> {
  await act(async () => viewport?.resizeTo(height, offsetTop))
}

async function zoom(scale: number): Promise<void> {
  await act(async () => viewport?.zoomTo(scale))
}

beforeEach(() => {
  viewport = new FakeVisualViewport(LAYOUT_HEIGHT)
  Object.defineProperty(window, 'innerHeight', { value: LAYOUT_HEIGHT, configurable: true })
  Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true })
})

afterEach(() => {
  Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true })
})

describe('the keyboard the browser reports', () => {
  it('reads nothing covered while the visual viewport fills the layout one', async () => {
    const hook = await occlusion()
    expect(hook.current).toBe(0)
  })

  it('lifts by the strip the visual viewport stops covering', async () => {
    const hook = await occlusion()
    await resize(464)
    expect(hook.current).toBe(336)
  })

  it('counts an offset visual viewport, which a height alone would read as keyboard', async () => {
    const hook = await occlusion()
    await resize(464, 100)
    expect(hook.current).toBe(236)
  })

  it('follows a scroll that moves the offset without resizing anything', async () => {
    const hook = await occlusion()
    await resize(464)
    await act(async () => viewport?.scrollTo(50))
    expect(hook.current).toBe(286)
  })

  it('drops back to nothing when the keyboard closes', async () => {
    const hook = await occlusion()
    await resize(464)
    await resize(LAYOUT_HEIGHT)
    expect(hook.current).toBe(0)
  })

  it('reads the keyboard already up at mount, which sends no event', async () => {
    viewport?.resizeTo(464)
    const hook = await occlusion()
    expect(hook.current).toBe(336)
  })

  it('never reports a negative strip, whatever the two viewports disagree about', async () => {
    // Mobile Safari reports a visual viewport taller than the layout one mid-scroll.
    const hook = await occlusion()
    await resize(LAYOUT_HEIGHT + 120)
    expect(hook.current).toBe(0)
  })

  it('reads a pinch zoom as no keyboard, because geometry alone cannot tell them apart', async () => {
    const hook = await occlusion()
    await zoom(2)
    expect(hook.current).toBe(0)
  })

  it('goes back to measuring once the zoom is released', async () => {
    const hook = await occlusion()
    await zoom(2)
    await zoom(1)
    await resize(464)
    expect(hook.current).toBe(336)
  })

  it('answers 0 for a keyboard raised while the page is zoomed, which is the accepted loss', async () => {
    const hook = await occlusion()
    await zoom(2)
    await resize(232)
    expect(viewport?.scale).toBe(2)
    expect(hook.current).toBe(0)
  })

  it('takes a viewport that reports no scale as unzoomed', async () => {
    // `scale` is absent on older WebViews.
    const hook = await occlusion()
    if (viewport !== null) {
      viewport.scale = undefined
    }
    await resize(464)
    expect(hook.current).toBe(336)
  })

  it('answers 0 when the effect finds no visual viewport to subscribe to', async () => {
    Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true })
    const hook = await occlusion()
    expect(hook.current).toBe(0)
  })

  it('removes both listeners on unmount', async () => {
    const hook = await occlusion()
    expect(viewport?.counts).toEqual({ resize: 1, scroll: 1 })
    hook.unmount()
    expect(viewport?.counts).toEqual({ resize: 0, scroll: 0 })
  })
})

/** The pair a sheet animates with: events rather than state, each with duration 0. */
describe('the keyboard as events, for a sheet', () => {
  it('shows by the uncovered strip and hides once when it closes', () => {
    const { calls, unsubscribe } = sheet()
    viewport?.resizeTo(464)
    viewport?.resizeTo(LAYOUT_HEIGHT)
    viewport?.resizeTo(LAYOUT_HEIGHT)
    expect(calls).toEqual(['show 336 0', 'hide 0'])
    unsubscribe()
    expect(viewport?.counts).toEqual({ resize: 0, scroll: 0 })
  })

  it('hides a keyboard that was already up when it subscribed', async () => {
    viewport?.resizeTo(464)
    const { calls, unsubscribe } = sheet()
    viewport?.resizeTo(LAYOUT_HEIGHT)
    expect(calls).toEqual(['hide 0'])
    unsubscribe()
    // The hook seeds from the same strip, so it must come back down too.
    viewport?.resizeTo(464)
    const hook = await occlusion()
    expect(hook.current).toBe(336)
    await resize(LAYOUT_HEIGHT)
    expect(hook.current).toBe(0)
  })

  it('stays silent while the visual viewport covers nothing', () => {
    const { calls, unsubscribe } = sheet()
    viewport?.resizeTo(LAYOUT_HEIGHT)
    expect(calls).toEqual([])
    unsubscribe()
  })

  it('reads a keyboard already up, and 0 without a visual viewport', () => {
    viewport?.resizeTo(464)
    expect(currentSoftKeyboardHeight()).toBe(336)
    Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true })
    expect(currentSoftKeyboardHeight()).toBe(0)
    expect(() => sheet().unsubscribe()).not.toThrow()
  })
})

const softKeyboard = () => mountHookAsync(() => useSoftKeyboard(), undefined)

/** The shell's side of the bridge, as the entry publishes it: the height `init` last carried. */
function createShellKeyboard(initial = 0) {
  let height = initial
  const listeners = new Set<(height: number) => void>()
  return {
    source: {
      read: () => height,
      subscribe: (listener: (height: number) => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    },
    move: (next: number) => {
      height = next
      for (const listener of listeners) {
        listener(next)
      }
    },
    listenerCount: () => listeners.size
  }
}

describe('the state a native screen reads, from the browser outside the shell', () => {
  it('is open exactly while something is covered', async () => {
    const hook = await softKeyboard()
    expect(hook.current).toEqual({ height: 0, visible: false })
    await resize(464)
    expect(hook.current).toEqual({ height: 336, visible: true })
    await resize(LAYOUT_HEIGHT)
    expect(hook.current).toEqual({ height: 0, visible: false })
  })
})

// The WebView's IME insets are zeroed, so inside the shell the height arrives over the bridge.
describe('the keyboard the shell says covers the page', () => {
  afterEach(() => {
    publishShellKeyboardSource(null)
  })

  it('answers the height the shell sent, and ignores the visual viewport', async () => {
    const shell = createShellKeyboard()
    publishShellKeyboardSource(shell.source)
    const state = await softKeyboard()
    const lifted = await occlusion()
    // Pixel_API_37: the IME opens at 312 and the suggestion strip grows it to 346.
    for (const height of [312, 346]) {
      await act(async () => shell.move(height))
      expect(state.current).toEqual({ height, visible: true })
      expect(lifted.current).toBe(height)
    }
    await resize(464)
    expect(state.current.height).toBe(346)
    await act(async () => shell.move(0))
    expect(state.current).toEqual({ height: 0, visible: false })
    expect(lifted.current).toBe(0)
    state.unmount()
    lifted.unmount()
    expect(shell.listenerCount()).toBe(0)
  })

  it('reads a keyboard already up at mount, which the shell sent in the first init', async () => {
    publishShellKeyboardSource(createShellKeyboard(312).source)
    expect(currentSoftKeyboardHeight()).toBe(312)
    const hook = await softKeyboard()
    expect(hook.current).toEqual({ height: 312, visible: true })
  })

  it('hands a sheet each height as a show and the close as one hide', () => {
    const shell = createShellKeyboard()
    publishShellKeyboardSource(shell.source)
    const { calls, unsubscribe } = sheet()
    viewport?.resizeTo(464)
    shell.move(312)
    shell.move(346)
    shell.move(0)
    shell.move(0)
    expect(calls).toEqual(['show 312 0', 'show 346 0', 'hide 0'])
    unsubscribe()
    expect(shell.listenerCount()).toBe(0)
    expect(viewport?.counts).toEqual({ resize: 0, scroll: 0 })
  })
})
