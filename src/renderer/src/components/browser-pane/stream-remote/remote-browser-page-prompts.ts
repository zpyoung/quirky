import type {
  BrowserPagePromptRequest,
  BrowserPagePromptResult,
  BrowserStreamedPagePromptKind
} from '../../../../../shared/browser-page-prompt'
import type { RemoteBrowserDialogPage } from './remote-browser-javascript-dialog'
import type { RemoteBrowserRpcCall } from './remote-browser-page-session'
import type { BrowserViewerFileChooserRequest } from '../../../../../shared/browser-viewer-file-transfer'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import {
  finishRemoteBrowserFiles,
  pickRemoteBrowserFiles,
  reportRemoteBrowserFileFailure,
  uploadRemoteBrowserFiles
} from './remote-browser-viewer-files'

type StreamedPrompt = BrowserPagePromptRequest<BrowserStreamedPagePromptKind>

export type RemoteBrowserPagePromptAsks = {
  ask: (request: StreamedPrompt, signal: AbortSignal) => Promise<unknown>
  reportFailed: (request: StreamedPrompt) => void
  confirmExternal: (
    requestId: string,
    url: string,
    origin: string | null,
    signal: AbortSignal
  ) => Promise<string | null>
  openExternal: (approvalToken: string) => Promise<boolean>
}

export class RemoteBrowserPagePrompts {
  private readonly pending = new Map<string, AbortController>()

  constructor(
    private readonly asks: RemoteBrowserPagePromptAsks,
    private readonly callRpc: RemoteBrowserRpcCall
  ) {}

  show(request: StreamedPrompt, { target }: RemoteBrowserDialogPage, runtimeId: string): void {
    if (target.kind !== 'environment' || this.pending.has(request.requestId)) {
      return
    }
    const pairingRevision = getRuntimeEnvironmentRevision(target.environmentId)
    const prompt = new AbortController()
    this.pending.set(request.requestId, prompt)
    const external = request.kind === 'external-app' && request.details.url ? request.details : null
    void (async () => {
      const approval = external?.url
        ? await this.asks.confirmExternal(
            request.requestId,
            external.url,
            external.origin,
            prompt.signal
          )
        : null
      const answer = external
        ? approval
          ? true
          : null
        : await this.asks.ask(request, prompt.signal)
      if (prompt.signal.aborted) {
        return
      }
      const { result } = await this.callRpc<{ result: BrowserPagePromptResult }>(
        target,
        'browser.pagePromptAnswer',
        { requestId: request.requestId, answer },
        {
          timeoutMs: 15_000,
          suppressFeatureInteraction: true,
          expectedEnvironmentRuntimeId: runtimeId,
          expectedEnvironmentPairingRevision: pairingRevision
        }
      )
      if (result === 'failed') {
        this.asks.reportFailed(request)
      } else if (result === 'answered' && approval && !(await this.asks.openExternal(approval))) {
        this.asks.reportFailed(request)
      }
    })()
      .catch(() => {})
      .finally(() => {
        if (this.pending.get(request.requestId) === prompt) {
          this.pending.delete(request.requestId)
        }
      })
  }

  chooseFiles(
    { requestId, multiple }: BrowserViewerFileChooserRequest,
    { target }: RemoteBrowserDialogPage,
    runtimeId: string
  ): void {
    if (target.kind !== 'environment' || this.pending.has(requestId)) {
      return
    }
    const prompt = new AbortController()
    this.pending.set(requestId, prompt)
    const request = {
      target,
      requestId,
      runtimeId,
      pairingRevision: getRuntimeEnvironmentRevision(target.environmentId)
    }
    void (async () => {
      try {
        const files = await pickRemoteBrowserFiles(multiple)
        prompt.signal.throwIfAborted()
        const accepted = await uploadRemoteBrowserFiles(this.callRpc, request, files, () =>
          prompt.signal.throwIfAborted()
        )
        prompt.signal.throwIfAborted()
        await finishRemoteBrowserFiles(this.callRpc, request, accepted)
      } catch (error) {
        if (!prompt.signal.aborted) {
          reportRemoteBrowserFileFailure(error)
          void finishRemoteBrowserFiles(this.callRpc, request, false).catch(() => undefined)
        }
      } finally {
        if (this.pending.get(requestId) === prompt) {
          this.pending.delete(requestId)
        }
      }
    })()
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
