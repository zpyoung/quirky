import { parseLineColumn, parseLineHashFragment, type LineHashLocation } from './file-link-location'
import { fileUriToFilesystemPath } from './file-uri-path'

export type TerminalFileUrlTarget = {
  filePath: string
  line: number | null
  column: number | null
}

export type TerminalFileUrlTargetOptions = {
  allowUncHost?: boolean
}

function parseUrlPathLineSuffix(
  pathname: string
): ({ suffixLength: number } & LineHashLocation) | null {
  const match = /^.+?(:(\d+)(?::(\d+))?)$/.exec(pathname)
  if (!match) {
    return null
  }
  return { suffixLength: match[1].length, ...parseLineColumn(match[2], match[3]) }
}

export function resolveTerminalFileUrlTarget(
  parsed: URL,
  options: TerminalFileUrlTargetOptions = {}
): TerminalFileUrlTarget | null {
  if (parsed.hostname && parsed.hostname !== 'localhost' && !options.allowUncHost) {
    return null
  }

  const filePath = fileUriToFilesystemPath(parsed)
  if (!filePath) {
    return null
  }

  const hashTarget = parseLineHashFragment(parsed.hash)
  if (hashTarget) {
    return { filePath, line: hashTarget.line, column: hashTarget.column }
  }

  // encoded colons belong to the filename; only a literal URL suffix denotes a location
  const suffix = parseUrlPathLineSuffix(parsed.pathname)
  if (suffix) {
    const targetPath = filePath.slice(0, -suffix.suffixLength)
    if (!targetPath.endsWith('/') && !targetPath.endsWith('\\')) {
      return { filePath: targetPath, line: suffix.line, column: suffix.column }
    }
  }
  return { filePath, line: null, column: null }
}
