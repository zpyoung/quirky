import { z } from 'zod'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../../shared/browser-url'
import type { BrowserPageContextMenuState } from '../describe-page/browser-page-types'
import type { BrowserScreencastFrameMetadata } from '../../../../../shared/browser-screencast-protocol'
import type { BrowserTabInfo } from '../../../../../shared/runtime-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type {
  RemoteBrowserOperationToken,
  RemoteBrowserStreamToken,
  RemoteBrowserViewportSize
} from './remote-browser-stream-tokens'

export type RemoteBrowserRuntimeTarget = Extract<RuntimeClientTarget, { kind: 'environment' }>

export function decodeRemoteBrowserFrameUrl(url: string): Promise<void> {
  const image = new window.Image()
  image.decoding = 'async'
  image.src = url
  if (typeof image.decode === 'function') {
    return image.decode()
  }
  return new Promise((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = () => reject(new Error('Remote browser frame failed to decode.'))
  })
}

export const REMOTE_BROWSER_FIND_UNAVAILABLE_NOTICE_ID = 'remote-browser-find-unavailable'

export type RemoteBrowserPaneNotice = {
  // Identifies a notice that can be re-raised or retracted by whoever set it; an unidentified
  // notice is a one-off.
  id?: string
  kind: 'direct' | 'consequence'
  text: string
}

export type RemoteBrowserImagePoint = {
  x: number
  y: number
}

export type PendingRemoteBrowserWheel = {
  target: RemoteBrowserRuntimeTarget
  pageId: string
  operationToken: RemoteBrowserOperationToken
  point: RemoteBrowserImagePoint
  dx: number
  dy: number
}

export const WHEEL_DELTA_LINE = 1
export const WHEEL_DELTA_PAGE = 2

// The pane-owned effects the stream lifecycle calls back into: frame paint, viewport measurement,
// and the store/tab-close decision for a page that is gone.
export type RemoteBrowserStreamBridge = {
  applyTabInfo: (tab: Pick<BrowserTabInfo, 'url' | 'title'>) => void
  clearFrame: () => void
  handleFrameBytes: (token: RemoteBrowserStreamToken, bytes: Uint8Array<ArrayBufferLike>) => void
  closeMissingRemotePage: (remotePageId: string | null) => void
  waitForViewportSize: () => Promise<RemoteBrowserViewportSize | null>
  syncViewport: (pageId: string) => Promise<void>
}

export const NO_REMOTE_BROWSER_STREAM_BRIDGE: RemoteBrowserStreamBridge = {
  applyTabInfo: () => {},
  clearFrame: () => {},
  handleFrameBytes: () => {},
  closeMissingRemotePage: () => {},
  waitForViewportSize: async () => null,
  syncViewport: async () => {}
}

export type RemoteBrowserMouseButton = 'left' | 'middle' | 'right'

export function getRemoteBrowserMouseButton(button: number): RemoteBrowserMouseButton | null {
  if (button === 0) {
    return 'left'
  }
  if (button === 1) {
    return 'middle'
  }
  if (button === 2) {
    return 'right'
  }
  return null
}

/** Mouse back/forward buttons (DOM buttons 3 and 4) step the streamed page's history. */
export function getRemoteBrowserHistoryMethod(
  button: number
): 'browser.back' | 'browser.forward' | null {
  return button === 3 ? 'browser.back' : button === 4 ? 'browser.forward' : null
}

const MAX_MENU_FIELD_CHARS = 128 * 1024

export function buildRemoteContextMenuExpression(x: number, y: number): string {
  return `(() => {
    let x = ${JSON.stringify(x)};
    let y = ${JSON.stringify(y)};
    let doc = document;
    let target = doc.elementFromPoint(x, y);
    for (let depth = 0; target?.contentDocument && depth < 32; depth++) {
      const bounds = target.getBoundingClientRect();
      const style = doc.defaultView.getComputedStyle(target);
      x -= bounds.left + target.clientLeft + (parseFloat(style.paddingLeft) || 0);
      y -= bounds.top + target.clientTop + (parseFloat(style.paddingTop) || 0);
      doc = target.contentDocument;
      target = doc.elementFromPoint(x, y);
    }
    const inaccessibleFrame = ['IFRAME', 'FRAME', 'FENCEDFRAME', 'OBJECT', 'EMBED'].includes(target?.tagName);
    const bound = (value) => value && value.length <= ${MAX_MENU_FIELD_CHARS} ? value : '';
    const anchor = target?.closest('a[href]');
    const image = target?.closest('img');
    const nonTextInputs = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'];
    const field = target?.tagName === 'TEXTAREA' || (target?.tagName === 'INPUT' && !nonTextInputs.includes(target.type)) ? target : null;
    let editor = field || (target?.isContentEditable ? target : null);
    while (!field && editor?.parentElement?.isContentEditable) {
      editor = editor.parentElement;
    }
    if (editor && editor !== doc.activeElement && !editor.contains(doc.activeElement)) {
      editor.focus({ preventScroll: true });
    }
    const selection = doc.getSelection();
    if (!field && editor && selection && typeof doc.caretRangeFromPoint === 'function') {
      const inSelection = !selection.isCollapsed && selection.rangeCount > 0 &&
        Array.prototype.some.call(selection.getRangeAt(0).getClientRects(), (rect) =>
          x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
      const caret = inSelection ? null : doc.caretRangeFromPoint(x, y);
      if (caret && editor.contains(caret.startContainer)) {
        selection.removeAllRanges();
        selection.addRange(caret);
      }
    }
    const writable = Boolean(editor) && !(field?.readOnly || field?.disabled);
    const selectionText = inaccessibleFrame || field?.type === 'password' ? '' :
      typeof field?.selectionStart === 'number'
        ? field.value.slice(field.selectionStart, field.selectionEnd)
        : String(selection ?? '');
    return JSON.stringify({
      linkUrl: bound(anchor?.href),
      pageUrl: bound(location.href),
      imageUrl: bound(image?.currentSrc || image?.src),
      selectionText: bound(selectionText),
      editable: editor ? {
        canUndo: writable && doc.queryCommandEnabled('undo'),
        canRedo: writable && doc.queryCommandEnabled('redo'),
        canCut: writable && Boolean(selectionText),
        canCopy: Boolean(selectionText),
        canPaste: writable,
        canSelectAll: !field?.disabled
      } : null
    });
  })()`
}

const ProbedContextMenu = z.object({
  linkUrl: z.string().max(MAX_MENU_FIELD_CHARS).catch(''),
  pageUrl: z.string().max(MAX_MENU_FIELD_CHARS).catch(''),
  selectionText: z.string().max(MAX_MENU_FIELD_CHARS).catch(''),
  imageUrl: z.string().max(MAX_MENU_FIELD_CHARS).catch(''),
  editable: z
    .object({
      canUndo: z.boolean(),
      canRedo: z.boolean(),
      canCut: z.boolean(),
      canCopy: z.boolean(),
      canPaste: z.boolean(),
      canSelectAll: z.boolean()
    })
    .nullable()
    .catch(null)
})

export function readRemoteContextMenuResult(
  result: unknown
): Pick<
  BrowserPageContextMenuState,
  'linkUrl' | 'pageUrl' | 'selectionText' | 'editable' | 'image'
> | null {
  const parsed = ProbedContextMenu.safeParse(readRemoteBrowserEvalJson(result))
  if (!parsed.success) {
    return null
  }
  const { linkUrl, pageUrl, selectionText, editable, imageUrl } = parsed.data
  return {
    linkUrl: linkUrl ? normalizeBrowserNavigationUrl(redactKagiSessionToken(linkUrl)) : null,
    pageUrl: redactKagiSessionToken(pageUrl || 'about:blank'),
    selectionText,
    editable: editable ? { ...editable, spelling: { suggestions: [], misspelledWord: '' } } : null,
    image: imageUrl ? { url: redactKagiSessionToken(imageUrl), canCopy: false } : null
  }
}

export function readRemoteBrowserEvalJson(result: unknown): unknown {
  if (
    !result ||
    typeof result !== 'object' ||
    !('result' in result) ||
    typeof result.result !== 'string'
  ) {
    return null
  }
  try {
    return JSON.parse(result.result)
  } catch {
    return null
  }
}

export function readRemoteCssViewportSize(result: unknown): RemoteBrowserViewportSize | null {
  if (!result || typeof result !== 'object') {
    return null
  }
  const raw = (result as { result?: unknown }).result
  if (typeof raw !== 'string') {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as { width?: unknown; height?: unknown }
    const width = getPositiveFiniteNumber(parsed.width)
    const height = getPositiveFiniteNumber(parsed.height)
    return width && height ? { width, height } : null
  } catch {
    return null
  }
}

// Why: one runtime screencast is shared, and any later subscriber can re-emulate the page at
// its own size without notifying this pane. The cached CSS viewport — and this pane's own
// requested size — only describe the page while frames still report the size we asked for;
// once someone else owns the viewport, the per-frame device size is the only accurate basis
// for pointer mapping. Same guard covers our own resize before the restart lands.
export function resolveRemoteBrowserCssViewport(input: {
  cssViewportSize: RemoteBrowserViewportSize | null
  requestedViewportSize: RemoteBrowserViewportSize | null
  frameMetadata: BrowserScreencastFrameMetadata | null
  naturalSize: RemoteBrowserViewportSize
}): RemoteBrowserViewportSize {
  const deviceWidth = getPositiveFiniteNumber(input.frameMetadata?.deviceWidth)
  const deviceHeight = getPositiveFiniteNumber(input.frameMetadata?.deviceHeight)
  const requestedWidth = getPositiveFiniteNumber(input.requestedViewportSize?.width)
  const requestedHeight = getPositiveFiniteNumber(input.requestedViewportSize?.height)
  // Sizes in device pixels cover fewer CSS pixels on a zoomed page.
  const zoom = getPositiveFiniteNumber(input.frameMetadata?.zoomFactor) ?? 1
  const framesMatchRequest =
    (deviceWidth === null || requestedWidth === null || deviceWidth === requestedWidth) &&
    (deviceHeight === null || requestedHeight === null || deviceHeight === requestedHeight)
  if (!framesMatchRequest) {
    return {
      width: (deviceWidth ?? input.naturalSize.width) / zoom,
      height: (deviceHeight ?? input.naturalSize.height) / zoom
    }
  }
  return {
    width:
      getPositiveFiniteNumber(input.cssViewportSize?.width) ??
      (requestedWidth ?? deviceWidth ?? input.naturalSize.width) / zoom,
    height:
      getPositiveFiniteNumber(input.cssViewportSize?.height) ??
      (requestedHeight ?? deviceHeight ?? input.naturalSize.height) / zoom
  }
}

// Why the image's own box and not the pane's: the frame is letterboxed inside the pane, so only
// the rect it is drawn in says which page pixel sits under the pointer.
export function mapRemoteBrowserClientPoint(input: {
  clientX: number
  clientY: number
  frameRect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>
  cssViewport: RemoteBrowserViewportSize
}): RemoteBrowserImagePoint | null {
  const { frameRect, cssViewport } = input
  if (
    frameRect.width <= 0 ||
    frameRect.height <= 0 ||
    cssViewport.width <= 0 ||
    cssViewport.height <= 0
  ) {
    return null
  }
  const x = ((input.clientX - frameRect.left) / frameRect.width) * cssViewport.width
  const y = ((input.clientY - frameRect.top) / frameRect.height) * cssViewport.height
  return {
    x: Math.round(Math.min(cssViewport.width, Math.max(0, x))),
    y: Math.round(Math.min(cssViewport.height, Math.max(0, y)))
  }
}

export function getPositiveFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function getRemoteBrowserDeviceScaleFactor(): number {
  if (typeof window === 'undefined') {
    return 1
  }
  const scale = Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1
  return Math.min(2, Math.max(1, Number(scale.toFixed(2))))
}
