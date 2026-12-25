// What one call of Pi's edit tools asks for, and exactly what it makes of a file. Only text that Pi
// matched as written is reproduced: a looser match can't be told from another program's change.

import { z } from 'zod'
import type { EditTool } from '../../../shared/harness-bridge/edit-versions-contract'
import {
  decodeRevertText,
  withoutByteOrderMark
} from '../../native-chat/turn-review/revert/revert-text-form'

const replacementSchema = z.object({ oldText: z.string(), newText: z.string() })
type Replacement = z.infer<typeof replacementSchema>

export type EditOperation = { path: string } & ({ content: string } | { edits: Replacement[] })

const writeArguments = z.object({ path: z.string(), content: z.string() })
const editArguments = z.object({
  path: z.string(),
  edits: z.unknown().optional(),
  oldText: z.unknown().optional(),
  newText: z.unknown().optional()
})

/** Pi also takes the list as JSON text, or one replacement by itself. */
function listed(edits: unknown): unknown[] | null {
  if (edits === undefined || edits === null || (typeof edits === 'string' && !edits.trim())) {
    return []
  }
  try {
    const value: unknown = typeof edits === 'string' ? JSON.parse(edits) : edits
    return Array.isArray(value) ? value : [value]
  } catch {
    return null
  }
}

/** The arguments as Pi reported them; null for a form Quirky doesn't know. */
export function readEditOperation(tool: EditTool, args: unknown): EditOperation | null {
  if (tool === 'write') {
    return writeArguments.safeParse(args).data ?? null
  }
  const given = editArguments.safeParse(args).data
  const list = given && listed(given.edits)
  if (!given || !list) {
    return null
  }
  const own = replacementSchema.safeParse(given).data
  const edits = z
    .array(replacementSchema)
    .min(1)
    .safeParse(own ? [...list, own] : list).data
  return edits ? { path: given.path, edits } : null
}

const withLineFeeds = (text: string): string => text.replace(/\r\n?/g, '\n')

/** The ending of the line at `offset`, or of the line before when it is the last. */
function lineEndingAt(text: string, offset: number): string {
  const next = text.indexOf('\n', offset)
  const at = next === -1 ? text.lastIndexOf('\n', offset) : next
  if (at === -1) {
    return text.includes('\r') ? '\r' : '\n'
  }
  return text[at - 1] === '\r' ? '\r\n' : '\n'
}

/** Pi matches with plain line feeds, but keeps every ending outside the replaced ranges. */
function replaceIn(content: string, edits: readonly Replacement[]): string | null {
  const plain = withLineFeeds(content)
  const places: { start: number; end: number; text: string }[] = []
  for (const { oldText, newText } of edits) {
    const wanted = withLineFeeds(oldText)
    const start = wanted === '' ? -1 : plain.indexOf(wanted)
    const end = start + wanted.length
    if (start === -1 || plain.includes(wanted, end)) {
      return null
    }
    places.push({ start, end, text: withLineFeeds(newText) })
  }
  places.sort((a, b) => a.start - b.start)

  let removed = 0
  let pair = content.indexOf('\r\n')
  const original = (offset: number): number => {
    while (pair !== -1 && pair - removed < offset) {
      removed += 1
      pair = content.indexOf('\r\n', pair + 2)
    }
    return offset + removed
  }
  let result = ''
  const add = (part: string): void => {
    // Pi keeps a carriage return and the line feed after it from becoming one line ending.
    result += result.endsWith('\r') && part.startsWith('\n') ? `\n${part}` : part
  }
  let from = 0
  let last = 0
  for (const { start, end, text } of places) {
    if (start < last) {
      return null
    }
    const at = original(start)
    add(content.slice(from, at))
    add(text.replaceAll('\n', lineEndingAt(content, at)))
    from = original(end)
    last = end
  }
  add(content.slice(from))
  return result
}

/** The file after the operation; null when it could not have run on these contents. */
export function applyEditOperation(operation: EditOperation, before: Buffer | null): Buffer | null {
  if ('content' in operation) {
    return Buffer.from(operation.content, 'utf8')
  }
  const text = before && decodeRevertText(before)
  if (text === null) {
    return null
  }
  const content = withoutByteOrderMark(text)
  const replaced = replaceIn(content, operation.edits)
  return replaced === null
    ? null
    : Buffer.from(text.slice(0, text.length - content.length) + replaced, 'utf8')
}
