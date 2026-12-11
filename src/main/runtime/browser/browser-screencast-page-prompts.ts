import type { BrowserScreencastResult } from '../../../shared/runtime-browser-contracts'
import { addBrowserPagePromptViewer } from '../../browser/browser-page-prompt-viewers'
import { addScopedBrowserJavaScriptDialogViewer } from '../../browser/browser-javascript-dialogs'

/** Asks this viewer the page's prompts; null when it didn't ask for them or isn't a paired device, whose answer can be checked. */
export function askScreencastViewerPagePrompts(
  guestWebContentsId: number,
  pagePrompts: 1 | undefined,
  stream: {
    emit?: (event: BrowserScreencastResult) => void
    pairedDeviceId?: string
    clientKind?: 'mobile' | 'runtime'
  },
  scopedDialogSubscription?: string
): (() => void) | null {
  const { emit, pairedDeviceId } = stream
  if (!emit || !pairedDeviceId) {
    return null
  }
  const stopPrompts =
    pagePrompts === 1
      ? addBrowserPagePromptViewer(guestWebContentsId, {
          pairedDeviceId,
          show: (request) => emit({ type: 'pagePrompt', request }),
          close: (requestId) => emit({ type: 'pagePromptClosed', requestId })
        })
      : null
  const stopDialogs =
    scopedDialogSubscription && (stream.clientKind === 'runtime' || stream.clientKind === 'mobile')
      ? addScopedBrowserJavaScriptDialogViewer(guestWebContentsId, {
          pairedDeviceId,
          subscriptionId: scopedDialogSubscription,
          show: (receipt, dialog) =>
            emit({
              type: 'dialog',
              dialogType: dialog.type,
              message: dialog.message,
              defaultPromptText: dialog.defaultPromptText,
              origin: dialog.origin,
              receipt
            }),
          close: (receipt) => emit({ type: 'dialogClosed', receipt })
        })
      : null
  return stopPrompts && stopDialogs
    ? () => {
        stopPrompts()
        stopDialogs()
      }
    : (stopPrompts ?? stopDialogs)
}
