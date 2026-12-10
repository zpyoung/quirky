import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserLocalPagePrompt } from '../../../../shared/browser-page-prompt'
import type {
  ConfirmationDialogContextValue,
  ConfirmationDialogOptions
} from '@/components/confirmation-dialog-context'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

import { subscribeBrowserPagePrompts } from './browser-page-prompts'
import { setBrowserGuestShown } from './host-guest/browser-guest-activity'
import { useAppStore } from '@/store'
import { buildBrowserPage, buildWorkspaceFromPage } from '@/store/slices/browser-page-records'

const respondPagePrompt = vi.fn()
let unsubscribePrompts: (() => void) | undefined

function installSubscription(confirm: ConfirmationDialogContextValue): {
  emit: (request: BrowserLocalPagePrompt) => void
  close: (requestId: string) => void
} {
  let listener: ((request: BrowserLocalPagePrompt) => void) | null = null
  let closedListener: ((event: { requestId: string }) => void) | null = null
  vi.stubGlobal('window', {
    api: {
      browser: {
        onPagePromptRequest: (callback: (request: BrowserLocalPagePrompt) => void) => {
          listener = callback
          return () => {}
        },
        onPagePromptClosed: (callback: (event: { requestId: string }) => void) => {
          closedListener = callback
          return () => {}
        },
        respondPagePrompt
      }
    }
  })
  unsubscribePrompts = subscribeBrowserPagePrompts(confirm)
  if (!listener || !closedListener) {
    throw new Error('page prompts did not subscribe')
  }
  return {
    emit: (request) => listener?.(request),
    close: (requestId) => closedListener?.({ requestId })
  }
}

beforeEach(() => {
  respondPagePrompt.mockReset()
  respondPagePrompt.mockResolvedValue('answered')
  toastError.mockReset()
})

afterEach(() => {
  unsubscribePrompts?.()
  unsubscribePrompts = undefined
  vi.unstubAllGlobals()
})

describe('browser page prompts', () => {
  it("asks with the prompt's own kind and sends back its answer", async () => {
    // Stands in for the user typing into the dialog's fields and pressing Sign in.
    const confirm = vi.fn(async (options: ConfirmationDialogOptions) => {
      options.fields?.onConfirmed({ username: 'qa', password: 'hunter2' })
      return true
    })
    const { emit } = installSubscription(confirm)

    emit({
      requestId: 'r1',
      kind: 'http-auth',
      details: { origin: 'https://staging.acme.com', retry: false }
    })

    await vi.waitFor(() =>
      expect(respondPagePrompt).toHaveBeenCalledWith({
        requestId: 'r1',
        answer: { username: 'qa', password: 'hunter2' }
      })
    )
  })

  it('dismisses the prompt without answering when main closes the request', async () => {
    const confirm = vi.fn<ConfirmationDialogContextValue>(
      (options) =>
        new Promise((resolve) => options.signal?.addEventListener('abort', () => resolve(false)))
    )
    const { emit, close } = installSubscription(confirm)

    emit({
      requestId: 'r2',
      kind: 'external-app',
      details: { appName: 'Slack', scheme: 'slack', origin: 'https://slack.com' }
    })
    close('r2')

    await Promise.resolve()
    expect(confirm.mock.calls[0][0].signal?.aborted).toBe(true)
    expect(respondPagePrompt).not.toHaveBeenCalled()
  })

  it("says so when the user said yes but Quirky couldn't carry it out", async () => {
    respondPagePrompt.mockResolvedValue('failed')
    const { emit } = installSubscription(
      vi.fn<ConfirmationDialogContextValue>().mockResolvedValue(true)
    )

    emit({
      requestId: 'r3',
      kind: 'external-app',
      details: { appName: null, scheme: 'zoommtg', origin: null }
    })

    await vi.waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Couldn't open an app for this zoommtg link. It may not be installed."
      )
    )
  })

  it('waits for the late owner’s split to be focused and re-holds without answering on blur', async () => {
    const worktreeId = 'wt-late'
    const workspaceId = 'workspace-late'
    const pageId = 'page-late'
    const page = buildBrowserPage(
      workspaceId,
      worktreeId,
      'https://example.com',
      'Example',
      null,
      pageId
    )
    const {
      browserTabsByWorktree,
      browserPagesByWorkspace,
      unifiedTabsByWorktree,
      groupsByWorktree,
      activeGroupIdByWorktree
    } = useAppStore.getState()
    const firstAnswer = Promise.withResolvers<boolean>()
    const delivered = Promise.withResolvers<void>()
    const confirm = vi
      .fn<ConfirmationDialogContextValue>()
      .mockImplementationOnce(({ signal }) => {
        signal?.addEventListener('abort', () => firstAnswer.resolve(false), { once: true })
        return firstAnswer.promise
      })
      .mockResolvedValueOnce(true)
    respondPagePrompt.mockImplementationOnce(async () => {
      delivered.resolve()
      return 'answered'
    })
    const { emit } = installSubscription(confirm)

    try {
      emit({
        requestId: 'request-late',
        browserPageId: pageId,
        kind: 'javascript-dialog',
        details: { type: 'confirm', message: 'Continue?', defaultPromptText: '', origin: null }
      })
      expect(confirm).not.toHaveBeenCalled()

      useAppStore.setState({
        browserTabsByWorktree: {
          ...browserTabsByWorktree,
          [worktreeId]: [buildWorkspaceFromPage(workspaceId, worktreeId, page, [pageId])]
        },
        browserPagesByWorkspace: { ...browserPagesByWorkspace, [workspaceId]: [page] },
        unifiedTabsByWorktree: {
          ...unifiedTabsByWorktree,
          [worktreeId]: [
            {
              id: 'tab-browser',
              worktreeId,
              entityId: workspaceId,
              groupId: 'browser',
              contentType: 'browser',
              label: 'Example',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: page.createdAt
            }
          ]
        },
        groupsByWorktree: {
          ...groupsByWorktree,
          [worktreeId]: [
            { id: 'other', worktreeId, activeTabId: null, tabOrder: [] },
            { id: 'browser', worktreeId, activeTabId: 'tab-browser', tabOrder: ['tab-browser'] }
          ]
        },
        activeGroupIdByWorktree: { ...activeGroupIdByWorktree, [worktreeId]: 'other' }
      })
      setBrowserGuestShown(pageId, true)
      expect(confirm).not.toHaveBeenCalled()

      const focus = (groupId: string): void => {
        useAppStore.setState({
          activeGroupIdByWorktree: { ...activeGroupIdByWorktree, [worktreeId]: groupId }
        })
      }
      focus('browser')
      expect(confirm).toHaveBeenCalledTimes(1)

      focus('other')
      expect(confirm.mock.calls[0]?.[0].signal?.aborted).toBe(true)
      focus('browser')

      await delivered.promise
      expect(respondPagePrompt).toHaveBeenCalledExactlyOnceWith({
        requestId: 'request-late',
        answer: { accept: true, promptText: '' }
      })
    } finally {
      setBrowserGuestShown(pageId, false)
      useAppStore.setState({
        browserTabsByWorktree,
        browserPagesByWorkspace,
        unifiedTabsByWorktree,
        groupsByWorktree,
        activeGroupIdByWorktree
      })
    }
  })
})
