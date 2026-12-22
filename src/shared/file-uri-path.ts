/** A `%` not followed by two hex digits is a literal `%`. */
export function escapeLiteralPercent(text: string): string {
  return text.replace(/%(?![0-9A-Fa-f]{2})/g, '%25')
}
export function filesystemPathToFileUri(filePath: string): string {
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/')
  return encodedPath.startsWith('/') ? `file://${encodedPath}` : `file:///${encodedPath}`
}

export function fileUriToFilesystemPath(url: URL): string | null {
  if (url.protocol !== 'file:') {
    return null
  }

  let decodedPath: string
  try {
    // URL keeps a bare % from hrefs like 100%.md, so read it as itself instead of failing the path.
    decodedPath = decodeURIComponent(escapeLiteralPercent(url.pathname))
  } catch {
    return null
  }

  if (url.hostname && url.hostname !== 'localhost') {
    return `//${url.hostname}${decodedPath}`
  }

  return decodedPath
}
