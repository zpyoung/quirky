export type EditorEndOfLine = 'auto' | 'lf' | 'crlf'
export type EditorLineEnding = '\n' | '\r\n'

export const DEFAULT_EDITOR_END_OF_LINE: EditorEndOfLine = 'auto'

export function normalizeEditorEndOfLine(value: unknown): EditorEndOfLine {
  return value === 'lf' || value === 'crlf' ? value : DEFAULT_EDITOR_END_OF_LINE
}

/**
 * The ending a model with no line breaks yet should adopt; null keeps the editor's default.
 * Auto keeps LF: every host Quirky edits files on (macOS, Linux) uses it.
 */
export function resolveNewModelLineEnding(args: {
  setting: unknown
  language: string
}): EditorLineEnding | null {
  // Why: the editor's built-in [shellscript] default is LF and outranks the global choice.
  if (args.language === 'shellscript') {
    return null
  }
  const setting = normalizeEditorEndOfLine(args.setting)
  if (setting === 'auto') {
    return null
  }
  return setting === 'crlf' ? '\r\n' : '\n'
}
