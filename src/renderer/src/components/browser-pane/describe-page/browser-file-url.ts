import { getRuntimePathBasename } from '../../../../../shared/cross-platform-path'

export type LocalBrowserHtmlFile = {
  fileName: string
  filePath: string
}

export function browserFileUrlToAbsolutePath(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'file:') {
      return null
    }
    const hostPrefix =
      parsed.hostname && parsed.hostname !== 'localhost' ? `//${parsed.hostname}` : ''
    return `${hostPrefix}${decodeURIComponent(parsed.pathname)}`
  } catch {
    return null
  }
}

export function getLocalBrowserHtmlFile(url: string): LocalBrowserHtmlFile | null {
  const filePath = browserFileUrlToAbsolutePath(url)
  if (!filePath || !/\.html?$/i.test(filePath)) {
    return null
  }
  const fileName = getRuntimePathBasename(filePath)
  return fileName ? { fileName, filePath } : null
}
