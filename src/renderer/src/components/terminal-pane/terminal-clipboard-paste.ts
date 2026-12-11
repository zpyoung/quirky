import {
  isClipboardTextTooLargeError,
  type ReadClipboardTextOptions
} from '../../../../shared/clipboard-text'
import { textOnlyLabelsCopiedFiles } from '../../../../shared/clipboard-file-labels'
import type {
  TerminalClipboardPayload,
  TerminalClipboardReadTarget
} from '../../../../shared/terminal-clipboard-payload'
import { isWebClientLocation } from '@/lib/web-client-location'
import { TERMINAL_PASTE_MAX_BYTES } from './terminal-paste-limits'
import type { TerminalPasteTextOptions } from './terminal-paste-model'

type SaveClipboardImageAsTempFile = (args?: {
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
}) => Promise<string | null>

export type TerminalClipboardCopiedFiles = {
  readPaths: () => Promise<string[]>
  hasImage: () => Promise<boolean | null>
  /** Reports its own failures, like a drop. */
  paste: (paths: string[]) => Promise<void>
}

type PasteTerminalClipboardDeps = {
  readCapturedPaste?: (target: TerminalClipboardReadTarget) => Promise<TerminalClipboardPayload>
  readClipboardText: (options?: ReadClipboardTextOptions) => Promise<string>
  saveClipboardImageAsTempFile: SaveClipboardImageAsTempFile
  copiedFiles?: TerminalClipboardCopiedFiles
  pasteText: (
    text: string,
    options?: TerminalPasteTextOptions
  ) => boolean | void | Promise<boolean | void>
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
  onLocalImagePasted?: (filePath: string) => void
  forceBracketedMultilineTextPaste?: boolean
  protectedMultilineTextPasteOptions?: TerminalPasteTextOptions
  onTextPasteError?: (error: unknown) => void
  onImagePasteError?: (error: unknown) => void
}

export type TerminalClipboardPasteResult =
  | { status: 'pasted'; kind: 'file-paths' | 'image-path' | 'text' }
  | {
      status: 'skipped'
      reason:
        | 'empty'
        | 'image-paste-failed'
        | 'image-paste-rejected'
        | 'text-paste-failed'
        | 'text-paste-rejected'
        | 'text-too-large'
    }

export function getDesktopTerminalClipboardReader(): PasteTerminalClipboardDeps['readCapturedPaste'] {
  return isWebClientLocation() ? undefined : window.api.ui.readTerminalClipboardPaste
}

export async function pasteTerminalClipboard({
  readCapturedPaste,
  readClipboardText,
  saveClipboardImageAsTempFile,
  copiedFiles,
  pasteText,
  connectionId,
  runtimeEnvironmentId,
  forceBracketedMultilineTextPaste = false,
  protectedMultilineTextPasteOptions,
  onTextPasteError,
  onImagePasteError,
  onLocalImagePasted
}: PasteTerminalClipboardDeps): Promise<TerminalClipboardPasteResult> {
  let captured: TerminalClipboardPayload | undefined
  let text = ''
  const copiedFilePathsRead = readCapturedPaste
    ? undefined
    : copiedFiles?.readPaths().catch(() => [])
  try {
    if (readCapturedPaste) {
      captured = await readCapturedPaste({ connectionId, runtimeEnvironmentId })
      text = captured.kind === 'text' ? captured.text : ''
    } else {
      text = await readClipboardText({ maxBytes: TERMINAL_PASTE_MAX_BYTES })
    }
  } catch (error) {
    if (isClipboardTextTooLargeError(error)) {
      onTextPasteError?.(error)
      return { status: 'skipped', reason: 'text-too-large' }
    }
    if (readCapturedPaste) {
      onImagePasteError?.(error)
      return { status: 'skipped', reason: 'image-paste-failed' }
    }
    // Why: browser clipboard text reads can fail for image-only clipboards.
    // Still try the image path so Cmd/Ctrl+V works for screenshots.
  }
  const copiedFilePaths =
    captured?.kind === 'files' ? captured.paths : ((await copiedFilePathsRead) ?? [])
  // Unlabelled files beside a picture (screenshot tools, Windows image files) keep the image path.
  if (
    copiedFiles &&
    copiedFilePaths.length > 0 &&
    (captured?.kind === 'files' ||
      (text
        ? textOnlyLabelsCopiedFiles(text, copiedFilePaths)
        : !(await copiedFiles.hasImage().catch(() => false))))
  ) {
    await copiedFiles.paste(copiedFilePaths)
    return { status: 'pasted', kind: 'file-paths' }
  }
  if (text) {
    try {
      const textOptions =
        protectedMultilineTextPasteOptions ??
        (forceBracketedMultilineTextPaste ? { forceBracketedPasteForMultiline: true } : undefined)
      const result = await (textOptions ? pasteText(text, textOptions) : pasteText(text))
      if (result === false) {
        return { status: 'skipped', reason: 'text-paste-rejected' }
      }
      return { status: 'pasted', kind: 'text' }
    } catch (error) {
      onTextPasteError?.(error)
      return { status: 'skipped', reason: 'text-paste-failed' }
    }
  }

  try {
    const filePath = captured
      ? captured.kind === 'image'
        ? captured.path
        : null
      : await saveClipboardImageAsTempFile({ connectionId, runtimeEnvironmentId })
    if (!filePath) {
      return { status: 'skipped', reason: 'empty' }
    }
    const result = await pasteText(filePath, {
      // Why: a generated clipboard-image path is terminal image injection, not
      // ordinary one-line text. Keep it off the Ctrl+C stale-text paste path.
      forceBracketedPaste: true,
      recoverImagePasteWebglAtlas: true
    })
    if (result === false) {
      return { status: 'skipped', reason: 'image-paste-rejected' }
    }
    if (!connectionId && !runtimeEnvironmentId) {
      onLocalImagePasted?.(filePath)
    }
    return { status: 'pasted', kind: 'image-path' }
  } catch (error) {
    onImagePasteError?.(error)
    return { status: 'skipped', reason: 'image-paste-failed' }
  }
}
