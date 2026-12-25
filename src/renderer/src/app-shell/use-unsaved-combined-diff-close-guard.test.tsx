// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ setContextualToursBlockingSurfaceVisible: vi.fn() })
}))

import { ConfirmationDialogProvider } from '@/components/confirmation-dialog'
import { rememberCombinedDiffDraft } from '@/components/editor/combined-diff/remember-view/combined-diff-draft.test-fixture'
import {
  clearCombinedDiffViewMemory,
  listCombinedDiffDrafts
} from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { dispatchWindowCloseRequest } from '@/components/window-close-request-coordinator'
import { useUnsavedCombinedDiffCloseGuard } from './use-unsaved-combined-diff-close-guard'

const confirmWindowClose = vi.fn()

function GuardHost(): null {
  useUnsavedCombinedDiffCloseGuard()
  return null
}

beforeEach(() => {
  vi.stubGlobal('api', { ui: { confirmWindowClose } })
  render(
    <ConfirmationDialogProvider>
      <GuardHost />
    </ConfirmationDialogProvider>
  )
})

afterEach(() => {
  cleanup()
  clearCombinedDiffViewMemory()
  confirmWindowClose.mockReset()
  vi.unstubAllGlobals()
})

it('keeps the window open when the user cancels discarding View all changes edits', async () => {
  rememberCombinedDiffDraft('view-1', '/repo', 'src/a.ts')
  rememberCombinedDiffDraft('view-2', '/repo', 'src/a.ts')

  const closing = dispatchWindowCloseRequest({ isQuitting: true })
  const dialog = await screen.findByRole('dialog', { name: 'Close without saving?' })
  expect(dialog.textContent?.match(/\/repo\/src\/a\.ts/g)).toHaveLength(1)
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await closing

  expect(confirmWindowClose).not.toHaveBeenCalled()
  expect(listCombinedDiffDrafts()).toHaveLength(2)
})

it('closes once the user agrees to discard the edits', async () => {
  rememberCombinedDiffDraft('view-1', '/repo', 'src/a.ts')

  const closing = dispatchWindowCloseRequest({ isQuitting: false })
  await userEvent.click(await screen.findByRole('button', { name: 'Discard edits' }))
  await closing

  expect(confirmWindowClose).toHaveBeenCalledTimes(1)
})

it('closes without asking when nothing is unsaved', async () => {
  await dispatchWindowCloseRequest({ isQuitting: true })

  expect(confirmWindowClose).toHaveBeenCalledTimes(1)
})
