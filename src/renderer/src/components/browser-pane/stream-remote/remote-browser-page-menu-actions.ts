import { translate } from '@/i18n/i18n'
import { blobToBase64, convertImageBlobToPng } from '@/lib/image-blob-png'
import { isWebClientLocation } from '@/lib/web-client-location'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { assertClipboardImageByteLengthWithinLimit } from '../../../../../shared/clipboard-image'
import type {
  PageMenuAction,
  PageMenuImageChunk,
  PageMenuReadImage
} from '../../../../../shared/rpc-contract/browser-page-menu-params'
import type { BrowserPageContextMenuActions } from '../assemble-chrome/browser-page-context-menu-items'
import type {
  RemoteBrowserPaneNotice,
  RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'
import { isRemoteBrowserPageMissingError } from './remote-browser-stream-errors'
import type { RemoteBrowserOperationToken } from './remote-browser-stream-tokens'

const RPC_OPTIONS = { timeoutMs: 15_000, suppressFeatureInteraction: true }

export type RemoteBrowserHostMenuActions = Pick<
  BrowserPageContextMenuActions,
  'replaceMisspelling' | 'addWordToDictionary' | 'saveImage' | 'copyImage'
>

type MenuScope = Omit<PageMenuReadImage, 'offset'>

async function readMenuImage(
  target: RemoteBrowserRuntimeTarget,
  scope: MenuScope,
  isCurrent: () => boolean
): Promise<Blob> {
  let bytes: Uint8Array<ArrayBuffer> | null = null
  let offset = 0
  while (isCurrent()) {
    const chunk = await callRuntimeRpc<PageMenuImageChunk>(
      target,
      'browser.pageMenu.readImage',
      { ...scope, offset },
      RPC_OPTIONS
    )
    assertClipboardImageByteLengthWithinLimit(chunk.size)
    bytes ??= new Uint8Array(chunk.size)
    const binary = atob(chunk.data)
    if (
      bytes.length !== chunk.size ||
      binary.length === 0 ||
      offset + binary.length > bytes.length
    ) {
      throw new Error(
        translate(
          'browser.remote.imageChangedDuringCopy',
          'The image changed while it was being copied.'
        )
      )
    }
    for (let index = 0; index < binary.length; index += 1) {
      bytes[offset + index] = binary.charCodeAt(index)
    }
    offset += binary.length
    if (offset === bytes.length) {
      return new Blob([bytes], { type: chunk.mimeType })
    }
  }
  throw new DOMException('The browser page changed.', 'AbortError')
}

export function remoteBrowserPageMenuActions({
  requestId,
  hasImage,
  runtimeTarget,
  remotePageId,
  runtimeWorktree,
  enqueueRemoteInput,
  createRemoteOperationToken,
  isCurrentRemoteOperationToken,
  closeMissingRemotePage,
  setPaneNotice
}: {
  requestId: string | undefined
  hasImage: boolean
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  remotePageId: string | null
  runtimeWorktree: string
  enqueueRemoteInput: (operation: () => Promise<void>) => Promise<void>
  createRemoteOperationToken: (pageId: string) => RemoteBrowserOperationToken | null
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  closeMissingRemotePage: (pageId: string) => void
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
}): RemoteBrowserHostMenuActions {
  if (!requestId || !remotePageId) {
    return {}
  }
  const scope = { worktree: runtimeWorktree, page: remotePageId, requestId }
  const onError = (error: unknown, token: RemoteBrowserOperationToken): void => {
    if (!isCurrentRemoteOperationToken(token)) {
      return
    }
    if (isRemoteBrowserPageMissingError(error)) {
      closeMissingRemotePage(remotePageId)
      return
    }
    setPaneNotice({ kind: 'direct', text: error instanceof Error ? error.message : String(error) })
  }
  const runAction = (action: PageMenuAction['action'], word?: string): void => {
    const target = runtimeTarget()
    const token = createRemoteOperationToken(remotePageId)
    if (!target || !token) {
      return
    }
    void enqueueRemoteInput(async () => {
      if (!isCurrentRemoteOperationToken(token)) {
        return
      }
      try {
        await callRuntimeRpc(
          target,
          'browser.pageMenu.action',
          { ...scope, action, word },
          RPC_OPTIONS
        )
      } catch (error) {
        onError(error, token)
      }
    })
  }

  const webClient = isWebClientLocation()
  const canWriteImage =
    !webClient ||
    (typeof ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function')
  return {
    replaceMisspelling: (word) => runAction('replaceMisspelling', word),
    addWordToDictionary: (word) => runAction('addWordToDictionary', word),
    ...(hasImage
      ? {
          saveImage: () => runAction('saveImage'),
          ...(canWriteImage
            ? {
                copyImage: () => {
                  const target = runtimeTarget()
                  const token = createRemoteOperationToken(remotePageId)
                  if (!target || !token || !isCurrentRemoteOperationToken(token)) {
                    return
                  }
                  const png = readMenuImage(target, scope, () =>
                    isCurrentRemoteOperationToken(token)
                  ).then(convertImageBlobToPng)
                  // In a web client the write must start in the click's activation turn.
                  const writing = webClient
                    ? Promise.all([
                        navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]),
                        png
                      ])
                    : png.then(blobToBase64).then(async (base64) => {
                        if (isCurrentRemoteOperationToken(token)) {
                          await window.api.ui.writeClipboardImage(`data:image/png;base64,${base64}`)
                        }
                      })
                  void writing.catch((error: unknown) => onError(error, token))
                }
              }
            : {})
        }
      : {})
  }
}
