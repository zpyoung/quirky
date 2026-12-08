import { fileURLToPath } from 'node:url'

const URI_LIST_MAX_BYTES = 256 * 1024

/** Paths for a list of file URLs; any entry that does not name a file means this is not a file copy. */
export function clipboardFilePathsFromUrls(urls: readonly string[]): string[] {
  // Finder can hand out file-reference URLs (/.file/id=…), which name no file.
  if (urls.some((url) => !url.startsWith('file://') || url.startsWith('file:///.file/id='))) {
    return []
  }
  const paths = urls.map((url) => fileURLToPath(url, { windows: false }))
  return paths.some((path) => path.includes('\0')) ? [] : paths
}

/** Electron 44+ exposes copied files as text/uri-list on every platform. */
export function clipboardFilePathsFromUriList(buffer: Buffer): string[] {
  if (buffer.byteLength > URI_LIST_MAX_BYTES) {
    return []
  }
  const urls = buffer
    .toString('utf8')
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
  return clipboardFilePathsFromUrls(urls)
}
