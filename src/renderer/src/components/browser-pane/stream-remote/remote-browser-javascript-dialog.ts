import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type {
  BrowserDialogReceipt,
  BrowserJavaScriptDialogAnswer,
  BrowserJavaScriptDialogPrompt
} from '../../../../../shared/browser-javascript-dialog'
import type { BrowserScreencastDialogResult } from '../../../../../shared/runtime-browser-contracts'
import type { RemoteBrowserRpcCall } from './remote-browser-page-session'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'

export type RemoteBrowserJavaScriptDialogAsk = (
  dialog: BrowserJavaScriptDialogPrompt,
  signal: AbortSignal
) => Promise<BrowserJavaScriptDialogAnswer | null>

export type RemoteBrowserDialogPage = {
  target: RuntimeClientTarget
  worktree: string
  pageId: string
}

function toJavaScriptDialog(
  event: BrowserScreencastDialogResult
): BrowserJavaScriptDialogPrompt | null {
  const type = event.dialogType
  // The host holds only these; asking about any other kind would offer an answer it refuses.
  if (type !== 'alert' && type !== 'confirm' && type !== 'prompt') {
    return null
  }
  return {
    type,
    message: event.message,
    defaultPromptText: event.defaultPromptText ?? '',
    origin: event.origin ?? null
  }
}

/** Asks the person about the streamed page's open dialog and answers it on the host. */
export class RemoteBrowserJavaScriptDialog {
  private open: { abort: AbortController; receipt?: BrowserDialogReceipt } | null = null

  constructor(
    private readonly deps: {
      askJavaScriptDialog: RemoteBrowserJavaScriptDialogAsk
      callRpc: RemoteBrowserRpcCall
    }
  ) {}

  show(
    event: BrowserScreencastDialogResult,
    page: RemoteBrowserDialogPage,
    runtimeId: string
  ): void {
    const dialog = toJavaScriptDialog(event)
    if (
      !dialog ||
      page.target.kind !== 'environment' ||
      (this.open && this.open.receipt?.requestId === event.receipt?.requestId)
    ) {
      return
    }
    this.close()
    const open = new AbortController()
    const pairingRevision = getRuntimeEnvironmentRevision(page.target.environmentId)
    this.open = { abort: open, receipt: event.receipt }
    void this.deps.askJavaScriptDialog(dialog, open.signal).then((answer) => {
      if (!open.signal.aborted) {
        void this.answerOnHost(
          page,
          answer,
          open.signal,
          runtimeId,
          pairingRevision,
          event.receipt
        ).catch(() => {})
      }
    })
  }

  /** The host closed it (answered here, by an agent or a phone, or by the page), or the stream ended. */
  close(receipt?: BrowserDialogReceipt): void {
    if (
      receipt &&
      (receipt.requestId !== this.open?.receipt?.requestId ||
        receipt.subscriptionId !== this.open?.receipt?.subscriptionId)
    ) {
      return
    }
    this.open?.abort.abort()
    this.open = null
  }

  // A failed answer leaves the dialog to the host, which dismisses it when this stream stops.
  private answerOnHost(
    { target, worktree, pageId }: RemoteBrowserDialogPage,
    answer: BrowserJavaScriptDialogAnswer | null,
    // Closing it elsewhere first must not let this answer reach the page's next dialog.
    signal: AbortSignal,
    runtimeId: string,
    pairingRevision: number | undefined,
    receipt?: BrowserDialogReceipt
  ): Promise<unknown> {
    const params = { worktree, page: pageId }
    const options = {
      timeoutMs: 15_000,
      suppressFeatureInteraction: true,
      signal,
      expectedEnvironmentRuntimeId: runtimeId,
      expectedEnvironmentPairingRevision: pairingRevision
    }
    if (receipt) {
      return this.deps.callRpc(target, 'browser.pagePromptAnswer', { ...receipt, answer }, options)
    }
    return answer?.accept
      ? this.deps.callRpc(
          target,
          'browser.dialogAccept',
          { ...params, text: answer.promptText },
          options
        )
      : this.deps.callRpc(target, 'browser.dialogDismiss', params, options)
  }
}
