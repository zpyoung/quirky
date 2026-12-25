import { Lexer } from 'marked'
import {
  appendPreserving,
  appendValue,
  parseHeading,
  parseLabel,
  fieldKey
} from './ledger-import-markdown-values'

type LegacySection = {
  legacyId?: string
  title?: string
  fields: Record<string, string>
}

// Returns -1 for an unclosed fence, so it cannot swallow the labels after it.
function findFenceEnd(lines: string[], start: number): number {
  const opener = /^(\s*(?:[-*+]\s+)?)(`{3,}(?=[^`]*$)|~{3,})/.exec(lines[start])
  if (!opener) {
    return -1
  }
  const [, prefix, marker] = opener
  for (let index = start + 1; index < lines.length; index++) {
    const bullet = /^(\s*)[-*+]\s/.exec(lines[index])
    if (bullet && bullet[1].length < prefix.length) {
      return -1
    }
    const closer = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[index])
    if (closer?.[1].startsWith(marker)) {
      return index
    }
  }
  return -1
}

export function splitSections(markdown: string): LegacySection[] {
  const sections: LegacySection[] = []
  let current: LegacySection | undefined
  let active: string | undefined
  const addText = (text: string, preserveIndent = false, readLabels = true) => {
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    let fenceEnd = -1
    for (const [index, line] of lines.entries()) {
      if (index > fenceEnd) {
        fenceEnd = findFenceEnd(lines, index)
      }
      const inFence = index <= fenceEnd
      const label = readLabels && !inFence ? parseLabel(line) : undefined
      if (label) {
        current ??= { fields: {} }
        active = fieldKey(label.key)
        current.fields[active] = appendValue(current.fields[active], label.value)
      } else if (active && current) {
        const preserved = preserveIndent || inFence ? line : line.replace(/^ {2}/, '')
        current.fields[active] = appendPreserving(current.fields[active], preserved)
      }
    }
  }

  for (const token of Lexer.lex(markdown)) {
    if (token.type === 'heading' && token.depth <= 2) {
      if (current && Object.keys(current.fields).length) {
        sections.push(current)
      }
      const parsed = parseHeading(token.text)
      current = { legacyId: parsed.id, title: parsed.title, fields: {} }
      active = undefined
      continue
    }
    if (token.type !== 'table' && 'raw' in token) {
      const isCode = token.type === 'code'
      addText(
        isCode ? `\n${token.raw}` : token.raw,
        isCode,
        !isCode || token.codeBlockStyle !== 'indented'
      )
    }
  }
  if (current && Object.keys(current.fields).length) {
    sections.push(current)
  }
  return sections
}
