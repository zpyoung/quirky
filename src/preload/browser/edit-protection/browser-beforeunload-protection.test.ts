// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from 'vitest'
import { watchBrowserBeforeUnload } from './browser-beforeunload-protection'

it.each(['listener', 'property'] as const)(
  'protects a document that adds an unload guard through a %s',
  (mode) => {
    const nativeTarget = new EventTarget()
    let handler: (() => void) | null = null
    const frame = Object.defineProperty(nativeTarget, 'onbeforeunload', {
      configurable: true,
      get: () => handler,
      set: (value: (() => void) | null) => {
        handler = value
      }
    })
    vi.stubGlobal('window', frame)
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const report = vi.fn()
    const ordinary = vi.fn()
    watchBrowserBeforeUnload(report)
    frame.addEventListener('loaded', ordinary)
    frame.dispatchEvent(new Event('loaded'))
    expect(ordinary).toHaveBeenCalledOnce()
    expect(report).not.toHaveBeenCalled()

    if (mode === 'listener') {
      frame.addEventListener('beforeunload', () => {})
    } else {
      Reflect.set(frame, 'onbeforeunload', vi.fn())
      expect(handler).not.toBeNull()
    }
    expect(report).toHaveBeenCalledOnce()
    frame.addEventListener('beforeunload', () => {})
    expect(report).toHaveBeenCalledOnce()
  }
)
