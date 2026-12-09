import { BrowserError } from '../../browser/browser-error'
import { runWithRequestedPageUrl } from '../../browser/browser-expected-page-url'
import {
  requirePresentedGuestContextMenu,
  type PresentedGuestContextMenu
} from '../../browser/browser-guest-context-menu-target'
import { readGuestMenuImage, type GuestMenuImage } from '../../browser/browser-guest-menu-image'
import { assertClipboardImageByteLengthWithinLimit } from '../../../shared/clipboard-image'
import {
  buildRemoteClipboardCommandExpression,
  buildRemoteCutDeleteExpression,
  readRemoteClipboardCommandResult
} from '../../../shared/remote-browser-clipboard-command'
import type {
  PageMenuAction,
  PageMenuActionResult,
  PageMenuImageChunk,
  PageMenuReadImage
} from '../../../shared/rpc-contract/browser-page-menu-params'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'

const IMAGE_CHUNK_BYTES = 2 * 1024 * 1024
const IMAGE_READ_LIFETIME_MS = 30_000

type CachedImage = {
  image: GuestMenuImage
  expiry: ReturnType<typeof setTimeout>
}

function unavailableAction(): BrowserError {
  return new BrowserError('browser_error', 'This action is no longer available in the page menu.')
}

export class RuntimeBrowserPageMenu {
  private readonly images = new WeakMap<PresentedGuestContextMenu, CachedImage>()

  constructor(
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'requireAgentBrowserBridge' | 'resolveBrowserCommandTarget' | 'resolveBrowserPageWebContents'
    >
  ) {}

  private async resolve(params: PageMenuAction | PageMenuReadImage): Promise<{
    guest: Electron.WebContents
    menu: PresentedGuestContextMenu
    worktreeId: string | undefined
    browserPageId: string
  }> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const { browserPageId, webContents: guest } = this.targets.resolveBrowserPageWebContents(
      target.worktreeId,
      target.browserPageId
    )
    return {
      browserPageId,
      worktreeId: target.worktreeId,
      guest,
      menu: requirePresentedGuestContextMenu(guest, params.requestId)
    }
  }

  async browserPageMenuAction(params: PageMenuAction): Promise<PageMenuActionResult> {
    const { guest, menu, worktreeId, browserPageId } = await this.resolve(params)
    const { editable } = menu.target
    const requireFocusedMenuFrame = (): Electron.WebFrameMain => {
      const current = requirePresentedGuestContextMenu(guest, params.requestId)
      if (!current.frame || guest.focusedFrame !== current.frame) {
        throw unavailableAction()
      }
      return current.frame
    }
    const { action, word } = params
    switch (action) {
      case 'undo':
      case 'redo':
      case 'selectAll': {
        if (
          !editable ||
          !(action === 'undo'
            ? editable.canUndo
            : action === 'redo'
              ? editable.canRedo
              : editable.canSelectAll)
        ) {
          throw unavailableAction()
        }
        requireFocusedMenuFrame()
        guest[action]()
        return { applied: true }
      }
      case 'copy':
      case 'cut': {
        if (!editable || !(action === 'copy' ? editable.canCopy : editable.canCut)) {
          throw unavailableAction()
        }
        const result = await requireFocusedMenuFrame().executeJavaScript(
          buildRemoteClipboardCommandExpression(action, null, params.requestId, false)
        )
        return { applied: true, clipboard: readRemoteClipboardCommandResult({ result }) }
      }
      case 'finishCut': {
        if (!editable?.canCut) {
          throw unavailableAction()
        }
        await requireFocusedMenuFrame().executeJavaScript(
          buildRemoteCutDeleteExpression(params.requestId)
        )
        return { applied: true }
      }
      case 'pasteText': {
        const text = params.text
        if (!editable?.canPaste || !text) {
          throw unavailableAction()
        }
        await runWithRequestedPageUrl({ expectUrl: guest.getURL() }, () =>
          this.targets
            .requireAgentBrowserBridge()
            .keyboardInsertText(text, worktreeId, browserPageId, (guestId) => {
              if (guestId !== guest.id) {
                throw unavailableAction()
              }
              requireFocusedMenuFrame()
            })
        )
        return { applied: true }
      }
      case 'replaceMisspelling': {
        if (!word || !editable?.spelling.suggestions.includes(word)) {
          throw unavailableAction()
        }
        requireFocusedMenuFrame()
        guest.replaceMisspelling(word)
        return { applied: true }
      }
      case 'addWordToDictionary': {
        if (!word || word !== editable?.spelling.misspelledWord) {
          throw unavailableAction()
        }
        if (!guest.session.addWordToSpellCheckerDictionary(word)) {
          throw new BrowserError('browser_error', 'The word could not be added to the dictionary.')
        }
        return { applied: true }
      }
      case 'saveImage': {
        if (!menu.imageUrl) {
          throw unavailableAction()
        }
        guest.downloadURL(menu.imageUrl)
        return { applied: true }
      }
    }
  }

  async browserPageMenuReadImage(params: PageMenuReadImage): Promise<PageMenuImageChunk> {
    const { guest, menu } = await this.resolve(params)
    if (!menu.imageUrl || !menu.target.image?.canCopy) {
      throw new BrowserError('browser_error', 'The image is no longer available in the page.')
    }
    const offset = params.offset ?? 0
    const cached = this.images.get(menu)
    const image =
      offset === 0 ? await readGuestMenuImage(guest, menu.frame, menu.imageUrl) : cached?.image
    if (!image || offset >= image.bytes.length) {
      throw new BrowserError('browser_error', 'The image is no longer available in the page.')
    }
    if (offset === 0) {
      assertClipboardImageByteLengthWithinLimit(image.bytes.length)
      requirePresentedGuestContextMenu(guest, params.requestId)
      const previous = this.images.get(menu)
      if (previous) {
        clearTimeout(previous.expiry)
        this.images.delete(menu)
      }
      if (image.bytes.length > IMAGE_CHUNK_BYTES) {
        const expiry = setTimeout(() => this.images.delete(menu), IMAGE_READ_LIFETIME_MS).unref()
        this.images.set(menu, { image, expiry })
      }
    }
    const end = Math.min(image.bytes.length, offset + IMAGE_CHUNK_BYTES)
    if (end === image.bytes.length) {
      if (cached) {
        clearTimeout(cached.expiry)
      }
      this.images.delete(menu)
    }
    return {
      mimeType: image.mimeType,
      size: image.bytes.length,
      data: image.bytes.subarray(offset, end).toString('base64')
    }
  }
}
