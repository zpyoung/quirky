/**
 * quirkyd's side of the desktop browser bridge: the desktops attached to it and the forwarded
 * requests waiting on their answers. The newest attachment serves; an older one takes over only
 * when the newer one detaches.
 */
import { randomUUID } from 'node:crypto'
import { BrowserError } from '../../browser/browser-error'
import {
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE,
  type DesktopBrowserBridgeEvent,
  type DesktopBrowserBridgeResultParams
} from '../../../shared/desktop-browser-bridge-protocol'
import type {
  DesktopBrowserBridgeDownloadAbortParams,
  DesktopBrowserBridgeDownloadWriteParams,
  DesktopBrowserBridgeFileReadParams
} from '../../../shared/desktop-browser-bridge-file-transfer-protocol'
import { readLocalFileRange } from '../../ipc/filesystem/local-file-range-read'
import { BrowserPathDownloadReceiver } from '../browser-path-download-receiver'

// Why below 32: the desktop answers over one subscription that holds at most 32 unacknowledged
// requests (remote-runtime-subscription-request-channel), so more would strand finished results.
export const MAX_PENDING_PER_ATTACHMENT = 16
const DESKTOP_DEADLINE_MARGIN_MS = 10_000
const MIN_DESKTOP_DEADLINE_MS = 1_000

type Attachment = {
  attachmentId: string
  connectionId: string
  pairedDeviceId: string
  /** True when the desktop declared it understands `cancel`; older desktops never receive one. */
  acceptsCancel?: boolean
  enforcesExpectUrl?: boolean
  capabilities?: readonly string[]
  emit: (event: DesktopBrowserBridgeEvent) => void
}

type PendingRequest = {
  attachmentId: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  readablePaths?: ReadonlySet<string>
}

export type DesktopBrowserBridgeForward = {
  method: string
  params: Record<string, unknown>
  workspaceId?: string
  readablePaths?: readonly string[]
  downloadPath?: string
}

type BridgeCaller = { connectionId: string; pairedDeviceId: string }

export class DesktopBrowserBridgeRegistry {
  private readonly attachments: Attachment[] = []
  private readonly pending = new Map<string, PendingRequest>()
  private readonly downloads = new BrowserPathDownloadReceiver()

  attach(input: Omit<Attachment, 'attachmentId'>): { attachmentId: string; detach(): void } {
    const attachment: Attachment = { ...input, attachmentId: randomUUID() }
    this.attachments.push(attachment)
    return {
      attachmentId: attachment.attachmentId,
      detach: () => this.detach(attachment.attachmentId)
    }
  }

  hasAttachment(): boolean {
    return this.attachments.length > 0
  }

  /** Commands go to the newest attachment only, so an older one behind it can't help. */
  newestAttachmentEnforcesExpectUrl(): boolean {
    return this.attachments.at(-1)?.enforcesExpectUrl === true
  }

  newestAttachmentDeclares(capability: string): boolean {
    return this.attachments.at(-1)?.capabilities?.includes(capability) ?? false
  }

  forward(
    request: DesktopBrowserBridgeForward,
    options: { timeoutMs: number; signal?: AbortSignal }
  ): Promise<unknown> {
    const attachment = this.attachments.at(-1)
    if (!attachment) {
      return Promise.reject(unavailableError())
    }
    if (this.pendingCount(attachment.attachmentId) >= MAX_PENDING_PER_ATTACHMENT) {
      return Promise.reject(
        new BrowserError('browser_busy', 'Too many browser commands are waiting on the desktop.')
      )
    }
    const { downloadPath } = request
    return downloadPath === undefined
      ? this.forwardTo(attachment, request, options)
      : this.forwardDownload(attachment, request, downloadPath, options)
  }

  private async forwardDownload(
    attachment: Attachment,
    request: DesktopBrowserBridgeForward,
    path: string,
    options: { timeoutMs: number; signal?: AbortSignal }
  ): Promise<{ path: string }> {
    const ticket = this.downloads.reserve(attachment.attachmentId, path)
    let keepTransfer = false
    try {
      await this.forwardTo(
        attachment,
        { ...request, params: { ...request.params, downloadTransferId: ticket.transferId } },
        options
      )
      const result = ticket.outcome
      if (!result || 'failure' in result) {
        throw new BrowserError(
          'browser_download_failed',
          result?.failure ?? 'The desktop did not send the downloaded file.'
        )
      }
      return result
    } catch (error) {
      if (error instanceof BrowserError && error.code === 'browser_download_in_progress') {
        keepTransfer = true
        throw new BrowserError(
          error.code,
          `The download is still in progress and will be saved to ${path}.`
        )
      }
      if (
        error instanceof BrowserError &&
        error.code === 'browser_download_failed' &&
        ticket.outcome &&
        'failure' in ticket.outcome
      ) {
        throw new BrowserError(error.code, ticket.outcome.failure)
      }
      throw error
    } finally {
      if (!keepTransfer) {
        ticket.release()
      }
    }
  }

  private forwardTo(
    attachment: Attachment,
    request: DesktopBrowserBridgeForward,
    options: { timeoutMs: number; signal?: AbortSignal }
  ): Promise<unknown> {
    const requestId = randomUUID()
    return new Promise<unknown>((resolve, reject) => {
      const settle = (): void => {
        clearTimeout(timer)
        this.pending.delete(requestId)
        options.signal?.removeEventListener('abort', onAbort)
      }
      let emitted = false
      // Why: without this a command still queued on the desktop runs after the CLI gave up on it.
      const cancelOnDesktop = (): void => {
        if (!emitted || !attachment.acceptsCancel || !this.attachments.includes(attachment)) {
          return
        }
        try {
          attachment.emit({ type: 'cancel', requestId })
        } catch {
          // The socket is gone, so the desktop's own detach revokes the command.
        }
      }
      const onAbort = (): void => {
        settle()
        cancelOnDesktop()
        reject(new BrowserError('browser_aborted', 'The browser command was cancelled.'))
      }
      const timer = setTimeout(() => {
        settle()
        cancelOnDesktop()
        reject(
          new BrowserError('browser_timeout', 'The desktop did not answer the browser command.')
        )
      }, options.timeoutMs)
      this.pending.set(requestId, {
        attachmentId: attachment.attachmentId,
        resolve: (value) => {
          settle()
          resolve(value)
        },
        reject: (error) => {
          settle()
          reject(error)
        },
        timer,
        ...(request.readablePaths ? { readablePaths: new Set(request.readablePaths) } : {})
      })
      if (options.signal?.aborted) {
        onAbort()
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        attachment.emit({
          type: 'request',
          requestId,
          method: request.method,
          params: request.params,
          // Why shorter: the desktop must stop starting this before quirkyd gives up, transit included.
          timeoutMs: Math.max(
            MIN_DESKTOP_DEADLINE_MS,
            options.timeoutMs - DESKTOP_DEADLINE_MARGIN_MS
          ),
          ...(request.workspaceId ? { workspaceId: request.workspaceId } : {})
        })
        emitted = true
      } catch {
        this.pending.get(requestId)?.reject(unavailableError())
      }
    })
  }

  async readHostFile(caller: BridgeCaller, params: DesktopBrowserBridgeFileReadParams) {
    const pending = this.pendingFor(caller, params)
    if (!pending?.readablePaths?.has(params.path)) {
      throw new Error('desktop_browser_bridge_file_not_granted')
    }
    const chunk = await readLocalFileRange(params.path, params.offset, params.length)
    if (this.pendingFor(caller, params) !== pending) {
      throw new Error('desktop_browser_bridge_file_not_granted')
    }
    return { ...chunk, totalBytes: params.offset + chunk.bytesRead }
  }

  async writeDownload(caller: BridgeCaller, params: DesktopBrowserBridgeDownloadWriteParams) {
    if (!this.attachmentFor(caller, params.attachmentId)) {
      throw new Error('desktop_browser_bridge_attachment_unknown')
    }
    return this.downloads.write(params.attachmentId, params)
  }

  abortDownload(caller: BridgeCaller, params: DesktopBrowserBridgeDownloadAbortParams): boolean {
    return (
      this.attachmentFor(caller, params.attachmentId) !== undefined &&
      this.downloads.abort(params.attachmentId, params.transferId)
    )
  }

  /** Accepts an answer only from the socket and device the request was sent to. */
  settle(caller: BridgeCaller, result: DesktopBrowserBridgeResultParams): boolean {
    const pending = this.pendingFor(caller, result)
    if (!pending) {
      return false
    }
    if (result.ok) {
      pending.resolve(result.result)
    } else {
      pending.reject(new BrowserError(result.error.code, result.error.message, result.error.data))
    }
    return true
  }

  private pendingFor(
    caller: BridgeCaller,
    identity: { attachmentId: string; requestId: string }
  ): PendingRequest | undefined {
    const pending = this.pending.get(identity.requestId)
    return pending &&
      pending.attachmentId === this.attachmentFor(caller, identity.attachmentId)?.attachmentId
      ? pending
      : undefined
  }

  private attachmentFor(caller: BridgeCaller, attachmentId: string): Attachment | undefined {
    return this.attachments.find(
      (entry) =>
        entry.attachmentId === attachmentId &&
        entry.connectionId === caller.connectionId &&
        entry.pairedDeviceId === caller.pairedDeviceId
    )
  }

  private detach(attachmentId: string): void {
    const index = this.attachments.findIndex((entry) => entry.attachmentId === attachmentId)
    if (index === -1) {
      return
    }
    this.attachments.splice(index, 1)
    this.downloads.releaseOwner(attachmentId)
    for (const pending of this.pending.values()) {
      if (pending.attachmentId === attachmentId) {
        pending.reject(
          new BrowserError(
            DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
            'The Quirky desktop stopped sharing its browser before it answered.'
          )
        )
      }
    }
  }

  private pendingCount(attachmentId: string): number {
    let count = 0
    for (const pending of this.pending.values()) {
      if (pending.attachmentId === attachmentId) {
        count += 1
      }
    }
    return count
  }
}

function unavailableError(): BrowserError {
  return new BrowserError(
    DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
    DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE
  )
}

const registries = new WeakMap<object, DesktopBrowserBridgeRegistry>()
let hostEnabled = false

/** Only quirkyd serves the bridge; a desktop runtime never accepts an attach or forwards a call. */
export function setDesktopBrowserBridgeHostEnabled(enabled: boolean): void {
  hostEnabled = enabled
}

export function isDesktopBrowserBridgeHostEnabled(): boolean {
  return hostEnabled
}

export function getDesktopBrowserBridgeRegistry(runtime: {
  getRuntimeId(): string
}): DesktopBrowserBridgeRegistry {
  let registry = registries.get(runtime)
  if (!registry) {
    registry = new DesktopBrowserBridgeRegistry()
    registries.set(runtime, registry)
  }
  return registry
}
