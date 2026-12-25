import { parseHtmlSuperscriptLinkPayload } from './rich-markdown-html-superscript-link'
import type { RichMarkdownSourceTransport } from './rich-markdown-source-transport'
import { expandColumns } from './tiptap-marked-facade'

const ENVELOPE_BODY = /^([a-z-]+):([^:\]]*)(?::([^:\]]*):(\d+))?\]\]/

function removeIndent(line: string, columns: number): string {
  let index = 0
  while (/[ \t]/.test(line.charAt(index)) && expandColumns(line.slice(0, index)) < columns) {
    index += 1
  }
  const overshoot = expandColumns(line.slice(0, index)) - columns
  return ' '.repeat(Math.max(0, overshoot)) + line.slice(index)
}

function readEnvelopeSource(kind: string, value: string): string | undefined {
  switch (kind) {
    case 'document-link':
      return `[[${value}]]`
    case 'html-superscript-link':
      return parseHtmlSuperscriptLinkPayload(value)?.source
    default:
      return value
  }
}

/** Envelopes are made before the parser knows which text is code, where nothing else decodes them. */
export function restoreCodeSource(text: string, transport: RichMarkdownSourceTransport): string {
  const [start, ...pieces] = text.split(transport.authoredPrefix)
  let result = start
  let line = start.slice(start.lastIndexOf('\n') + 1)
  for (const piece of pieces) {
    const [raw = '', kind, value, codeSource, sourceIndent] = ENVELOPE_BODY.exec(piece) ?? []
    const tail = piece.slice(raw.length)
    const indent = expandColumns(/^[ \t]*/.exec(line)?.[0] ?? '')
    const removed = Math.max(0, Number(sourceIndent) - indent)
    if (!raw) {
      result += transport.authoredPrefix
    } else if (codeSource) {
      // The parser dedented the line the envelope is on, but not the lines inside it.
      result += decodeURIComponent(codeSource)
        .split('\n')
        .map((part, index) => (index === 0 ? part : removeIndent(part, removed)))
        .join('\n')
    } else {
      result +=
        readEnvelopeSource(kind, decodeURIComponent(value)) ?? transport.authoredPrefix + raw
    }
    result += tail
    if (tail.includes('\n')) {
      line = tail.slice(tail.lastIndexOf('\n') + 1)
    }
  }
  return result
}
