import type { WebContents, WebFrameMain } from 'electron'
import {
  assertClipboardImageBase64LengthWithinLimit,
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR
} from '../../shared/clipboard-image'
import { BrowserError } from './browser-error'
import { acquireElectronDebugger } from './electron-debugger-lease'
import { sendGuestCdpCommand } from './guest-cdp-command'

export type GuestMenuImage = { mimeType: string; bytes: Buffer }

type ResourceTree = {
  frame: { id: string; url: string; mimeType?: string }
  childFrames?: ResourceTree[]
  resources: { url: string; mimeType?: string }[]
}

function findImageResource(
  tree: ResourceTree,
  url: string
): { frameId: string; mimeType: string } | null {
  const resource =
    tree.frame.url === url ? tree.frame : tree.resources.find((item) => item.url === url)
  if (resource) {
    return { frameId: tree.frame.id, mimeType: resource.mimeType ?? '' }
  }
  for (const child of tree.childFrames ?? []) {
    const match = findImageResource(child, url)
    if (match) {
      return match
    }
  }
  return null
}

function imageNotLoaded(): BrowserError {
  return new BrowserError('browser_error', 'The image is no longer available in the page.')
}

async function readBlobImage(frame: WebFrameMain, url: string): Promise<GuestMenuImage> {
  const image = await frame.executeJavaScript(`(async () => {
    const response = await fetch(${JSON.stringify(url)});
    if (!response.ok) { return null; }
    const blob = await response.blob();
    if (blob.size > ${CLIPBOARD_IMAGE_MAX_SOURCE_BYTES}) { return { size: blob.size }; }
    const reader = new FileReader();
    const { promise, resolve, reject } = Promise.withResolvers();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
    const dataUrl = await promise;
    return { data: dataUrl.slice(dataUrl.indexOf(',') + 1), mimeType: blob.type };
  })()`)
  if (!image || typeof image !== 'object') {
    throw imageNotLoaded()
  }
  if ('size' in image) {
    throw new BrowserError('browser_error', CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
  }
  if (
    !('data' in image) ||
    typeof image.data !== 'string' ||
    !('mimeType' in image) ||
    typeof image.mimeType !== 'string'
  ) {
    throw imageNotLoaded()
  }
  assertClipboardImageBase64LengthWithinLimit(image.data.length)
  return { mimeType: image.mimeType, bytes: Buffer.from(image.data, 'base64') }
}

export async function readGuestMenuImage(
  guest: WebContents,
  frame: WebFrameMain | null,
  url: string
): Promise<GuestMenuImage> {
  if (url.startsWith('data:')) {
    const response = await fetch(url)
    return {
      mimeType: response.headers.get('content-type') ?? '',
      bytes: Buffer.from(await response.arrayBuffer())
    }
  }
  if (url.startsWith('blob:') && frame) {
    return readBlobImage(frame, url)
  }
  const fragment = url.indexOf('#')
  const resourceUrl = fragment === -1 ? url : url.slice(0, fragment)
  const { release } = acquireElectronDebugger(guest)
  try {
    await sendGuestCdpCommand(guest, 'Page.enable')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CDP Page.getResourceTree returns a frame tree with its loaded resources.
    const { frameTree } = (await sendGuestCdpCommand(guest, 'Page.getResourceTree')) as {
      frameTree: ResourceTree
    }
    const resource = findImageResource(frameTree, resourceUrl)
    if (!resource) {
      throw imageNotLoaded()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CDP Page.getResourceContent returns the content and its encoding.
    const { content, base64Encoded } = (await sendGuestCdpCommand(
      guest,
      'Page.getResourceContent',
      {
        frameId: resource.frameId,
        url: resourceUrl
      }
    )) as { content: string; base64Encoded: boolean }
    if (base64Encoded) {
      assertClipboardImageBase64LengthWithinLimit(content.length)
    }
    return {
      mimeType: resource.mimeType,
      bytes: Buffer.from(content, base64Encoded ? 'base64' : 'utf8')
    }
  } finally {
    release()
  }
}
