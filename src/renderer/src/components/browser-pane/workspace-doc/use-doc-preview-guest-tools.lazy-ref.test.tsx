// @vitest-environment happy-dom

/**
 * The annotation viewport bridge token used to sit in a `useRef(...)` argument, so every render of
 * a doc preview minted a fresh `crypto.randomUUID()` and threw it away — only the mount-time token
 * was ever read. Pin the mint count to the mount count.
 */
import { useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDocPreviewGuestTools } from './use-doc-preview-guest-tools'

const browserUuidCalls = vi.hoisted(() => ({ count: 0 }))

vi.mock('@/lib/browser-uuid', () => ({
  createBrowserUuid: () => {
    browserUuidCalls.count += 1
    return `00000000-0000-4000-8000-${String(browserUuidCalls.count).padStart(12, '0')}`
  }
}))

const cancelMarkup = vi.hoisted(() => vi.fn())
const cancelGrab = vi.hoisted(() => vi.fn())

vi.mock('@/hooks/useShortcutLabel', () => ({ useShortcutLabel: () => 'Cmd+G' }))
vi.mock('@/components/browser-pane/annotate/guest-annotation-viewport-bridge', () => ({
  syncGuestAnnotationViewportBridge: vi.fn()
}))
vi.mock('@/components/browser-pane/annotate/use-browser-page-annotation-send', () => ({
  useBrowserPageAnnotationSend: () => ({ browserAnnotations: [] })
}))
vi.mock('@/components/browser-pane/annotate/use-browser-page-grab-annotations', () => ({
  useBrowserPageGrabAnnotations: () => ({
    pendingAnnotationPayload: null,
    cancelPendingBrowserCapture: cancelGrab
  })
}))
vi.mock('@/components/browser-pane/annotate/use-browser-page-markup-capture', () => ({
  useBrowserPageMarkupCapture: () => ({ isActive: false, cancel: cancelMarkup })
}))
vi.mock('@/components/browser-pane/annotate/useGrabMode', () => ({
  useGrabMode: () => ({ state: 'idle', selectedPayloads: [] })
}))

let bumpRender: (() => void) | null = null

function Host(): null {
  const [, setTick] = useState(0)
  bumpRender = () => setTick((tick) => tick + 1)
  useDocPreviewGuestTools({
    previewId: 'preview-1',
    worktreeId: 'wt-1',
    grantId: 'grant-1',
    webviewRef: { current: null },
    containerRef: { current: null },
    toolsReady: true,
    isActive: true
  })
  return null
}

afterEach(() => {
  cleanup()
  browserUuidCalls.count = 0
  bumpRender = null
})

describe('useDocPreviewGuestTools annotation bridge token', () => {
  it('mints the bridge token once per mount, not once per render', () => {
    const countBeforeMount = browserUuidCalls.count
    render(<Host />)
    expect(browserUuidCalls.count - countBeforeMount).toBe(1)

    for (let i = 0; i < 20; i += 1) {
      act(() => bumpRender?.())
    }

    expect(browserUuidCalls.count - countBeforeMount).toBe(1)
  })
})
