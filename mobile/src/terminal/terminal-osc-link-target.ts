import { parseTerminalFileLinkText } from '../../../src/renderer/src/lib/terminal-links'
import { isWindowsAbsolutePathLike } from '../../../src/shared/cross-platform-path'
import {
  splitPathLineHash,
  type ParsedFileLinkLocation
} from '../../../src/shared/file-link-location'
import { resolveTerminalFileUrlTarget } from '../../../src/shared/terminal-file-url-target'

export type TerminalOscLinkTarget =
  | { kind: 'url'; url: string }
  | { kind: 'file'; fileTap: ParsedFileLinkLocation }

export function resolveTerminalOscLinkTarget(uri: string): TerminalOscLinkTarget | null {
  if (isWindowsAbsolutePathLike(uri)) {
    return resolveOscPathTarget(uri)
  }
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return resolveOscPathTarget(uri)
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return { kind: 'url', url: url.href }
  }
  const resolved = resolveTerminalFileUrlTarget(url)
  return resolved
    ? {
        kind: 'file',
        fileTap: { pathText: resolved.filePath, line: resolved.line, column: resolved.column }
      }
    : null
}

function resolveOscPathTarget(uri: string): TerminalOscLinkTarget | null {
  const hash = splitPathLineHash(uri)
  const path = parseTerminalFileLinkText(hash?.pathText ?? uri)
  if (!path) {
    return null
  }
  const { line, column } = hash ?? path
  return { kind: 'file', fileTap: { pathText: path.pathText, line, column } }
}
