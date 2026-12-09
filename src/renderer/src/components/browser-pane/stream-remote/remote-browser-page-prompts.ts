import type {
  BrowserPagePromptRequest,
  BrowserPagePromptResult,
  BrowserStreamedPagePromptKind
} from '../../../../../shared/browser-page-prompt'
import type { RemoteBrowserDialogPage } from './remote-browser-javascript-dialog'
import type { RemoteBrowserRpcCall } from './remote-browser-page-session'

type StreamedPrompt = BrowserPagePromptRequest<BrowserStreamedPagePromptKind>

export type RemoteBrowserPagePromptAsks = {
  ask: (request: StreamedPrompt, signal: AbortSignal) => Promise<unknown>
  reportFailed: (request: StreamedPrompt) => void
  openExternal: (url: string) => Promise<boolean>
}

export class RemoteBrowserPagePrompts {
  private readonly pending = new Map<string, AbortController>()

  constructor(
    private readonly asks: RemoteBrowserPagePromptAsks,
    private readonly callRpc: RemoteBrowserRpcCall
  ) {}

  show(request: StreamedPrompt, { target }: RemoteBrowserDialogPage): void {
    if (this.pending.has(request.requestId)) {
      return
    }
    const prompt = new AbortController()
    this.pending.set(request.requestId, prompt)
    void this.asks
      .ask(request, prompt.signal)
      .then(async (answer) => {
        if (prompt.signal.aborted) {
          return
        }
        const { result } = await this.callRpc<{ result: BrowserPagePromptResult }>(
          target,
          'browser.pagePromptAnswer',
          { requestId: request.requestId, answer },
          { timeoutMs: 15_000, suppressFeatureInteraction: true }
        )
        if (result === 'failed') {
          this.asks.reportFailed(request)
        } else if (
          result === 'answered' &&
          answer === true &&
          request.kind === 'external-app' &&
          request.details.url
        ) {
          if (!(await this.asks.openExternal(request.details.url))) {
            this.asks.reportFailed(request)
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (this.pending.get(request.requestId) === prompt) {
          this.pending.delete(request.requestId)
        }
      })
  }

  close(requestId: string): void {
    this.pending.get(requestId)?.abort()
    this.pending.delete(requestId)
  }

  closeAll(): void {
    for (const prompt of this.pending.values()) {
      prompt.abort()
    }
    this.pending.clear()
  }
}
