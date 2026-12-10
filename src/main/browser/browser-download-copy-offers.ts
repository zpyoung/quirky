import { randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'
import { BROWSER_DOWNLOAD_COPY_MAX_BYTES } from '../../shared/browser-download-copy-stream'
import { LOCAL_READ_OPEN_FLAGS } from '../ipc/filesystem/local-regular-file-read'
import { BrowserError } from './browser-error'

const OFFER_TTL_MS = 2 * 60_000
const MAX_OFFERS = 64

type FileIdentity = Pick<Stats, 'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'>
type CopyOffer = {
  deviceId: string
  savePath: string
  identity: FileIdentity
  expiry: NodeJS.Timeout
}
export type BrowserDownloadCopySource = { handle: FileHandle; identity: FileIdentity }

const offers = new Map<string, CopyOffer>()

export async function offerBrowserDownloadCopy(
  deviceId: string,
  savePath: string
): Promise<string | null> {
  const stat = await lstat(savePath).catch(() => null)
  if (!stat?.isFile() || stat.size > BROWSER_DOWNLOAD_COPY_MAX_BYTES) {
    return null
  }
  const copyId = randomUUID()
  const { dev, ino, size, mtimeMs, ctimeMs } = stat
  offers.set(copyId, {
    deviceId,
    savePath,
    identity: { dev, ino, size, mtimeMs, ctimeMs },
    expiry: setTimeout(() => offers.delete(copyId), OFFER_TTL_MS).unref()
  })
  for (const oldest of offers.keys()) {
    if (offers.size <= MAX_OFFERS) {
      break
    }
    forgetOffer(oldest)
  }
  return copyId
}

export async function claimBrowserDownloadCopy(
  deviceId: string,
  copyId: string
): Promise<BrowserDownloadCopySource> {
  const offer = offers.get(copyId)
  if (!offer || offer.deviceId !== deviceId) {
    throw new BrowserError(
      'browser_error',
      'This download is no longer available to copy. Download it again.'
    )
  }
  forgetOffer(copyId)
  const handle = await open(offer.savePath, LOCAL_READ_OPEN_FLAGS | constants.O_NOFOLLOW).catch(
    () => {
      throw new BrowserError('browser_error', 'The download could not be read on the server.')
    }
  )
  try {
    await assertBrowserDownloadCopyUnchanged(handle, offer.identity)
    return { handle, identity: offer.identity }
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
}

export async function assertBrowserDownloadCopyUnchanged(
  handle: FileHandle,
  identity: FileIdentity
): Promise<void> {
  const stat = await handle.stat()
  if (
    !stat.isFile() ||
    stat.dev !== identity.dev ||
    stat.ino !== identity.ino ||
    stat.size !== identity.size ||
    stat.mtimeMs !== identity.mtimeMs ||
    stat.ctimeMs !== identity.ctimeMs
  ) {
    throw new BrowserError(
      'browser_error',
      'The download changed on the server after it was saved. Download it again.'
    )
  }
}

export function releaseBrowserDownloadCopy(deviceId: string | undefined, copyId: string): boolean {
  const offer = offers.get(copyId)
  if (!offer || offer.deviceId !== deviceId) {
    return false
  }
  forgetOffer(copyId)
  return true
}

function forgetOffer(copyId: string): void {
  const offer = offers.get(copyId)
  if (offer) {
    clearTimeout(offer.expiry)
    offers.delete(copyId)
  }
}
