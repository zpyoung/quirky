import type { TerminalCursorContext } from '../../../../shared/terminal-composer-draft'

const PI_RULE = /^─{8,}(?:.*─)?$/u
const OPENCODE_GUTTER = '┃ '
const OPENCODE_PLACEHOLDER = /^(?:Ask anything…|Run a command…)(?: "[^"]*")?$/u
const OPENCODE_PASTED_MARKER = /\[Pasted ~\d+ lines?\]/u

export type HeldPromptAgent = 'pi' | 'opencode' | 'opencode2'

export function isHeldPromptAgent(agent: string | null | undefined): agent is HeldPromptAgent {
  return agent === 'pi' || agent === 'opencode' || agent === 'opencode2'
}

// Null is an unrecognized frame, not an empty editor.
export function readTerminalHeldPrompt(
  agent: HeldPromptAgent,
  context: TerminalCursorContext | null
): string | null {
  if (!context || context.cursorHidden) {
    return null
  }
  return agent === 'pi' ? readPiEditor(context) : readOpenCodeEditor(context)
}

function readPiEditor(context: TerminalCursorContext): string | null {
  const bottom = context.rowsBelow.findIndex((row) => /^─{8,}$/u.test(row))
  if (bottom === -1) {
    return null
  }
  const width = context.rowsBelow[bottom].length
  const cursor = context.rows.length - 1
  let top = cursor - 1
  while (top >= 0 && (context.rows[top].length < width || !PI_RULE.test(context.rows[top]))) {
    top--
  }
  if (top < 0 || context.rowsWrapped?.[top + 1] || context.rowsBelowWrapped?.[bottom]) {
    return null
  }
  return joinRows(context, top + 1, bottom)
}

function readOpenCodeEditor(context: TerminalCursorContext): string | null {
  const cursor = context.rows.length - 1
  const column = (context.rows[cursor] ?? '').indexOf(OPENCODE_GUTTER)
  if (column === -1) {
    return null
  }
  const inBox = (row: string | undefined): boolean =>
    row !== undefined &&
    row.slice(column).startsWith('┃') &&
    !row.slice(0, column).trim() &&
    (row.length === column + 1 || row[column + 1] === ' ')
  const value = (row: string): string => row.slice(column + OPENCODE_GUTTER.length)
  let top = cursor
  while (inBox(context.rows[top - 1])) {
    top--
  }
  let footer = 0
  while (inBox(context.rowsBelow[footer])) {
    footer++
  }
  const spacer = footer - 2
  if (
    top === cursor ||
    value(context.rows[top]) ||
    spacer < 0 ||
    value(context.rowsBelow[spacer]) ||
    !value(context.rowsBelow[footer - 1])
  ) {
    return null
  }
  const draft = joinRows(context, top + 1, spacer, value)
  if (OPENCODE_PASTED_MARKER.test(draft)) {
    return null
  }
  return !context.beforeCursor.slice(column + OPENCODE_GUTTER.length).trim() &&
    OPENCODE_PLACEHOLDER.test(draft)
    ? ''
    : draft
}

function joinRows(
  context: TerminalCursorContext,
  first: number,
  below: number,
  value: (row: string) => string = (row) => row
): string {
  const rows: string[] = []
  for (let index = first; index < context.rows.length; index++) {
    rows.push(
      `${index === first || context.rowsWrapped?.[index] ? '' : '\n'}${value(context.rows[index])}`
    )
  }
  for (let index = 0; index < below; index++) {
    rows.push(`${context.rowsBelowWrapped?.[index] ? '' : '\n'}${value(context.rowsBelow[index])}`)
  }
  return rows.join('')
}
