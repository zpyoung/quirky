import type { PtyHiddenOutputTail } from '../../../../shared/pty-model-restore-marker'
import { extractHiddenStartupRendererQueryData } from '../../../../shared/terminal-reply-query-extraction'
import { HIDDEN_TAIL_MAX_CHARS, HIDDEN_TAIL_MAX_TOTAL_CHARS } from './constants'
import { advanceEscapeBoundary } from './pty-escape-boundary'
import { ptySizes } from './visibility-state'

const C1_CONTROL_RE = /[\u0080-\u009f]/
const KITTY_GRAPHICS_APC = '\x1b_G'
// oxlint-disable-next-line no-control-regex -- ESC introduces the CSI pixel probe.
const PADDED_CSI_PIXEL_QUERY_RE = /\x1b\[0+1[46]t/
const KITTY_KEYBOARD_QUERY = '\x1b[?u'

export type HiddenTailChunk = { data: string; startSeq: number; startsAtGround: boolean }

export type RetainedHiddenPtyTail = {
  chunks: string[]
  chars: number
  startSeq: number
  cols: number
  rows: number
}

const tailsByPty = new Map<string, RetainedHiddenPtyTail>()
let retainedChars = 0

function fitsBudget(tailChars: number, addedChars: number): boolean {
  return (
    tailChars + addedChars <= HIDDEN_TAIL_MAX_CHARS &&
    retainedChars + addedChars <= HIDDEN_TAIL_MAX_TOTAL_CHARS
  )
}

export function startHiddenPtyTail(id: string, chunk: HiddenTailChunk): boolean {
  const size = ptySizes.get(id)
  if (!size || !chunk.startsAtGround || !fitsBudget(0, chunk.data.length)) {
    return false
  }
  tailsByPty.set(id, {
    chunks: [chunk.data],
    chars: chunk.data.length,
    startSeq: chunk.startSeq,
    cols: size.cols,
    rows: size.rows
  })
  retainedChars += chunk.data.length
  return true
}

export function appendHiddenPtyTail(id: string, chunk: HiddenTailChunk): boolean {
  const tail = tailsByPty.get(id)
  const size = ptySizes.get(id)
  if (
    !tail ||
    chunk.startSeq !== tail.startSeq + tail.chars ||
    size?.cols !== tail.cols ||
    size.rows !== tail.rows ||
    !fitsBudget(tail.chars, chunk.data.length)
  ) {
    return false
  }
  tail.chunks.push(chunk.data)
  tail.chars += chunk.data.length
  retainedChars += chunk.data.length
  return true
}

export function takeHiddenPtyTail(id: string): RetainedHiddenPtyTail | undefined {
  const tail = tailsByPty.get(id)
  if (tail) {
    tailsByPty.delete(id)
    retainedChars -= tail.chars
  }
  return tail
}

export function clearHiddenPtyTails(): void {
  tailsByPty.clear()
  retainedChars = 0
}

export function sealHiddenPtyTail(
  id: string,
  tail: RetainedHiddenPtyTail,
  streamSeq: number | undefined
): PtyHiddenOutputTail | undefined {
  const size = ptySizes.get(id)
  if (
    tail.startSeq + tail.chars !== streamSeq ||
    size?.cols !== tail.cols ||
    size.rows !== tail.rows
  ) {
    return undefined
  }
  const data = tail.chunks.length === 1 ? tail.chunks[0] : tail.chunks.join('')
  if (C1_CONTROL_RE.test(data)) {
    return undefined
  }
  if (data.includes('\x1b')) {
    // Graphics replies outlive the replay guard; raw view queries lack proof of an owner reply.
    if (
      data.includes(KITTY_GRAPHICS_APC) ||
      data.includes(KITTY_KEYBOARD_QUERY) ||
      PADDED_CSI_PIXEL_QUERY_RE.test(data) ||
      advanceEscapeBoundary('', data) !== ''
    ) {
      return undefined
    }
    const queries = extractHiddenStartupRendererQueryData(data, '')
    if (queries.statelessQueryData || queries.statefulQueryData || queries.oscColorQueryData) {
      return undefined
    }
  }
  return { data, startSeq: tail.startSeq, endSeq: streamSeq, cols: tail.cols, rows: tail.rows }
}
