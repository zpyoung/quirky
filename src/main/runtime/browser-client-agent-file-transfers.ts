import { BrowserPathDownloadReceiver } from './browser-path-download-receiver'
import type { RuntimeBrowserPageRegistry } from './runtime-browser-page-registry'

type FileTransfers = {
  downloads: BrowserPathDownloadReceiver
  uploadReads: Map<string, Map<string, number>>
}

const transfers = new WeakMap<RuntimeBrowserPageRegistry, FileTransfers>()

function filesFor(pages: RuntimeBrowserPageRegistry): FileTransfers {
  let files = transfers.get(pages)
  if (!files) {
    files = { downloads: new BrowserPathDownloadReceiver(), uploadReads: new Map() }
    transfers.set(pages, files)
  }
  return files
}

export function browserClientPathDownloads(
  pages: RuntimeBrowserPageRegistry
): BrowserPathDownloadReceiver {
  return filesFor(pages).downloads
}

export function releaseBrowserClientPathDownloads(
  pages: RuntimeBrowserPageRegistry,
  pageId: string,
  generation?: number
): void {
  transfers.get(pages)?.downloads.releaseOwner(pageId, generation)
}

function grantKey(pageId: string, generation: number): string {
  return `${pageId}\0${generation}`
}

export function grantClientPageUploadReads(
  pages: RuntimeBrowserPageRegistry,
  pageId: string,
  generation: number,
  paths: readonly string[]
): () => void {
  let released = false
  const { uploadReads } = filesFor(pages)
  const key = grantKey(pageId, generation)
  const grants = uploadReads.get(key) ?? new Map<string, number>()
  uploadReads.set(key, grants)
  for (const path of paths) {
    grants.set(path, (grants.get(path) ?? 0) + 1)
  }
  return () => {
    if (released) {
      return
    }
    released = true
    for (const path of paths) {
      const count = grants.get(path) ?? 0
      if (count > 1) {
        grants.set(path, count - 1)
      } else {
        grants.delete(path)
      }
    }
    if (grants.size === 0) {
      uploadReads.delete(key)
    }
  }
}

export function canReadClientPageUpload(
  pages: RuntimeBrowserPageRegistry,
  pageId: string,
  generation: number,
  path: string
): boolean {
  return transfers.get(pages)?.uploadReads.get(grantKey(pageId, generation))?.has(path) === true
}
