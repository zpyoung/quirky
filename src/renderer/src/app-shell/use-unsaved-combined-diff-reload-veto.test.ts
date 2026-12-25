// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { rememberCombinedDiffDraft } from '@/components/editor/combined-diff/remember-view/combined-diff-draft.test-fixture'
import { clearCombinedDiffViewMemory } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import {
  dispatchWindowCloseRequest,
  registerWindowCloseGuard
} from '@/components/window-close-request-coordinator'
import { registerUpdaterBeforeUnloadBypass } from '@/lib/updater-beforeunload'
import { QUIRKY_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../shared/renderer-shutdown-events'
import {
  QUIRKY_APP_RESTART_ABORTED_EVENT,
  QUIRKY_APP_RESTART_STARTED_EVENT
} from '../../../shared/updater-renderer-events'
import { useUnsavedCombinedDiffReloadVeto } from './use-unsaved-combined-diff-reload-veto'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn() } }))

/** Whether the page may unload, as the browser asks on a reload or a native close. */
function requestUnload(): boolean {
  return window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
}

describe('useUnsavedCombinedDiffReloadVeto', () => {
  const confirmWindowClose = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('api', { ui: { confirmWindowClose } })
    renderHook(() => useUnsavedCombinedDiffReloadVeto())
  })

  afterEach(() => {
    // A close that never lands would otherwise stay confirmed for the next test.
    window.dispatchEvent(new Event(QUIRKY_RENDERER_UNLOAD_PREVENTED_EVENT))
    cleanup()
    clearCombinedDiffViewMemory()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  it('holds back a reload only while View all changes has unsaved edits', () => {
    expect(requestUnload()).toBe(true)

    rememberCombinedDiffDraft('view', '/repo', 'src/a.ts')
    expect(requestUnload()).toBe(false)
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringContaining('View all changes'),
      expect.anything()
    )

    clearCombinedDiffViewMemory()
    expect(requestUnload()).toBe(true)
  })

  it('lets an intentional restart through, then protects the edits again if it aborts', () => {
    const unregister = registerUpdaterBeforeUnloadBypass()
    rememberCombinedDiffDraft('view', '/repo', 'src/a.ts')

    window.dispatchEvent(new Event(QUIRKY_APP_RESTART_STARTED_EVENT))
    expect(requestUnload()).toBe(true)

    window.dispatchEvent(new Event(QUIRKY_APP_RESTART_ABORTED_EVENT))
    expect(requestUnload()).toBe(false)
    unregister()
  })

  it('lets a confirmed window close land, then protects the edits again if it is prevented', async () => {
    rememberCombinedDiffDraft('view', '/repo', 'src/a.ts')

    await dispatchWindowCloseRequest({ isQuitting: true })
    expect(confirmWindowClose).toHaveBeenCalledTimes(1)
    // The native unload that follows the confirmation.
    expect(requestUnload()).toBe(true)

    window.dispatchEvent(new Event(QUIRKY_RENDERER_UNLOAD_PREVENTED_EVENT))
    expect(requestUnload()).toBe(false)
  })

  it('keeps protecting the edits after a window close is canceled', async () => {
    rememberCombinedDiffDraft('view', '/repo', 'src/a.ts')
    const unregister = registerWindowCloseGuard(() => false)

    await dispatchWindowCloseRequest({ isQuitting: false })
    unregister()
    expect(confirmWindowClose).not.toHaveBeenCalled()

    window.addEventListener('beforeunload', (event) => event.preventDefault(), { once: true })
    await dispatchWindowCloseRequest({ isQuitting: false })
    expect(confirmWindowClose).not.toHaveBeenCalled()

    expect(requestUnload()).toBe(false)
  })
})
