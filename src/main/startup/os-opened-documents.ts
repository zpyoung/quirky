import { stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FileDocument } from '../../shared/filesystem-entry-types'
import { ensureDefaultFloatingWorkspacePath } from '../ipc/floating-workspace-directory'
import {
  fileDocumentFromFilePath,
  isMarkdownDocumentName
} from '../../shared/markdown-document-paths'

export function isOsOpenedDocumentName(name: string): boolean {
  const extension = path.extname(name).toLowerCase()
  return isMarkdownDocumentName(name) || extension === '.csv' || extension === '.tsv'
}

// Why: a shell can only ever hand over the files the user selected; anything past this is a
// runaway argv, and buffering it unbounded would pin the paths for the whole session.
export const MAX_PENDING_OS_OPENED_DOCUMENTS = 32

/**
 * Resolves one argv entry to a local absolute path, or null if it is not one.
 *
 * Why file:// is accepted defensively: electron-builder appends the `%U` field code to the
 * generated Linux `Exec=` line, and `%U` is specified as "URLs". GLib turns out to decode a
 * local `file://` URI back to a plain path before spawning (measured on Ubuntu 24.04, via
 * the same `launch_uris` call a file manager makes), so the branch below is not what fires
 * there today — but the spec permits a URI, and a launcher that honours it literally would
 * otherwise be silently dropped. macOS `open-file` passes paths.
 */
function localPathFromArgument(argument: string): string | null {
  if (argument.startsWith('file://')) {
    try {
      // Why the explicit flag: without options Bun keeps malformed percent-escapes instead of throwing.
      return fileURLToPath(argument, { windows: false })
    } catch {
      return null
    }
  }
  return path.isAbsolute(argument) ? argument : null
}

/**
 * Absolute document paths an OS "Open With" put on a launch or second-instance argv.
 *
 * Why no executable/asar/dev-entry filtering: none of those argv entries end in a supported
 * extension, so the extension check already excludes them. Relative entries are dropped
 * because the shell always passes absolute paths and `cwd` is meaningless for a second instance.
 */
export function documentPathsFromArguments(argv: readonly string[]): string[] {
  const seen = new Set<string>()
  const paths: string[] = []
  for (const rawArgument of argv) {
    if (!rawArgument || rawArgument.startsWith('-')) {
      continue
    }
    const argument = localPathFromArgument(rawArgument)
    if (!argument || !isOsOpenedDocumentName(argument)) {
      continue
    }
    const normalized = path.normalize(argument)
    if (seen.has(normalized)) {
      continue
    }
    seen.add(normalized)
    paths.push(normalized)
  }
  return paths
}

/**
 * Buffers document paths the OS handed us until a renderer can receive them.
 *
 * Main pushes when a window is already live, and the renderer pulls the same buffer
 * when its listener attaches, so a cold-start "Open With" that lands before mount is
 * not dropped.
 */
export class OsOpenedDocumentState {
  private pending: string[] = []

  /** Returns true when argv carried at least one supported document path. */
  capture(argv: readonly string[], publish?: () => void): boolean {
    return this.add(documentPathsFromArguments(argv), publish)
  }

  /** Returns true when at least one path was a supported document. */
  captureFilePaths(filePaths: readonly string[], publish?: () => void): boolean {
    return this.add(documentPathsFromArguments(filePaths), publish)
  }

  consume(): string[] {
    const pending = this.pending
    this.pending = []
    return pending
  }

  /** Puts an undelivered batch back at the front so the next renderer still receives it. */
  restore(filePaths: readonly string[]): void {
    this.pending = [...filePaths, ...this.pending].slice(0, MAX_PENDING_OS_OPENED_DOCUMENTS)
  }

  private add(filePaths: readonly string[], publish?: () => void): boolean {
    if (filePaths.length === 0) {
      return false
    }
    const merged = [...this.pending]
    let index = 0
    for (; index < filePaths.length; index++) {
      if (merged.length >= MAX_PENDING_OS_OPENED_DOCUMENTS) {
        break
      }
      const filePath = filePaths[index]!
      if (!merged.includes(filePath)) {
        merged.push(filePath)
      }
    }
    if (index < filePaths.length) {
      // Why logged: the cap drops the tail of an oversized selection, and a file the
      // user explicitly asked to open must not vanish without leaving a trace.
      console.warn(
        `[os-open] Dropped ${filePaths.length - index} of ${filePaths.length} OS-opened documents; the pending queue is capped at ${MAX_PENDING_OS_OPENED_DOCUMENTS}.`
      )
    }
    this.pending = merged.slice(0, MAX_PENDING_OS_OPENED_DOCUMENTS)
    publish?.()
    return true
  }
}

/**
 * Turns OS-handed paths into the same document shape the floating workspace's own
 * file picker produces; the floating tab then reads each one as a user-named file.
 */
export async function resolveOsOpenedDocuments(
  filePaths: readonly string[]
): Promise<FileDocument[]> {
  const supportedPaths = documentPathsFromArguments(filePaths).slice(
    0,
    MAX_PENDING_OS_OPENED_DOCUMENTS
  )
  if (supportedPaths.length === 0) {
    return []
  }
  const floatingRoot = await ensureDefaultFloatingWorkspacePath()
  const documents: FileDocument[] = []
  for (const filePath of supportedPaths) {
    try {
      // Why: the shell can hand over a directory named like a document, or a path already
      // deleted by the time we resolve. Open only something that is really a file.
      if (!(await stat(filePath)).isFile()) {
        continue
      }
    } catch {
      continue
    }
    documents.push(
      fileDocumentFromFilePath(floatingRoot, filePath, {
        outsideRootRelativePath: 'basename'
      })
    )
  }
  return documents
}
