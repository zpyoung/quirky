import type { TerminalComposerDraft, TerminalCursorContext } from './terminal-composer-draft'

const BOX_TOP = /^( *)╭(?:─{8,}|─+ [^╮\r\n]+ ─{2,})╮\s*$/u
const BOX_BOTTOM = /^( *)╰─{8,}╯\s*$/u
const LAUNCHPAD = /^ *│ ❯ /u
const LAUNCHPAD_RIGHT = /│\s*$/u
const CHAT_PROMPT = /^ *⌸ *❯ ?(?:(?:INSERT|NORMAL) )?/u
const CHAT_EXPAND = /(?:^| {2,})⛶\s*$/u

export function detectDshComposerDraft(
  context: TerminalCursorContext
): TerminalComposerDraft | null {
  const cursor = context.rows.length - 1
  if (LAUNCHPAD.test(context.rows[cursor] ?? '') && BOX_TOP.test(context.rows[cursor - 1] ?? '')) {
    const before = context.beforeCursor.replace(LAUNCHPAD, '')
    // The launchpad prints an undimmed placeholder right of an empty cursor.
    if (!before.trim()) {
      return null
    }
    return {
      text: `${before}${context.afterCursor.replace(LAUNCHPAD_RIGHT, '')}`.trim(),
      promptRow: context.cursorViewportRow,
      cursorRow: context.cursorViewportRow,
      endRow: context.cursorViewportRow,
      promptGlyph: '❯'
    }
  }
  for (let first = cursor; first > 0; first--) {
    const header = context.rows[first] ?? ''
    const lead = CHAT_PROMPT.exec(header)?.[0]
    if (!lead) {
      if (/^\S/u.test(header) && context.rowsWrapped?.[first] !== true) {
        return null
      }
      continue
    }
    const frame = BOX_TOP.exec(context.rows[first - 1] ?? '')
    if (!frame) {
      continue
    }
    const foot = context.rowsBelow.findIndex((row) => BOX_BOTTOM.exec(row)?.[1] === frame[1])
    if (foot === -1) {
      return null
    }
    const last = cursor + foot
    // The empty one-row composer has a blank caret cell before the animated effort badge.
    if (first === last && /^\s/u.test(header.slice(lead.length))) {
      return null
    }
    let text = ''
    for (let row = first; row <= last; row++) {
      const below = row - cursor - 1
      const raw = (below < 0 ? context.rows[row] : context.rowsBelow[below]) ?? ''
      const typed = (below < 0 ? context.typedRows[row] : context.typedRowsBelow[below]) ?? ''
      const wrapped = below < 0 ? context.rowsWrapped?.[row] : context.rowsBelowWrapped?.[below]
      const nextWrap =
        row < cursor ? context.rowsWrapped?.[row + 1] : context.rowsBelowWrapped?.[below + 1]
      const indent = raw.search(/\S|$/u)
      if (row !== first && !wrapped && raw.trim() && indent < lead.length) {
        return null
      }
      let content =
        row === first
          ? typed.replace(CHAT_PROMPT, '').replace(CHAT_EXPAND, '')
          : wrapped
            ? typed
            : typed.slice(Math.min(indent, lead.length))
      if (!nextWrap) {
        content = content.trimEnd()
      }
      text += (row === first || wrapped ? '' : '\n') + content
    }
    text = text.trim()
    return text
      ? {
          text,
          promptRow: context.cursorViewportRow - (cursor - first),
          cursorRow: context.cursorViewportRow,
          endRow: context.cursorViewportRow + foot,
          promptGlyph: '❯'
        }
      : null
  }
  return null
}
