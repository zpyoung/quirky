import { createRedactedPasteDiagnostic } from './terminal-paste-diagnostics'
import {
  TERMINAL_PASTE_CHUNK_MAX_BYTES,
  TERMINAL_PASTE_DIRECT_MAX_BYTES,
  TERMINAL_PASTE_MAX_BYTES
} from './terminal-paste-limits'
import { measurePastePayloadMetadataWithYield } from '@/lib/paste-payload-metadata'
import type {
  TerminalPastePayload,
  TerminalPastePlan,
  TerminalPasteSource,
  TerminalPasteTarget
} from './terminal-paste-model'

type PlanTerminalPasteArgs = {
  text: string
  source: TerminalPasteSource
  target: TerminalPasteTarget
  forceBracketedPaste?: boolean
  forceBracketedPasteForMultiline?: boolean
  terminalBracketedPasteMode?: boolean
  hasRichText?: boolean
  maxDirectBytes?: number
  maxChunkBytes?: number
  maxBytes?: number
  measureYieldAfterCodeUnits?: number
  yieldToEventLoop?: () => Promise<void>
}

export async function planTerminalPasteWithYield({
  text,
  source,
  target,
  forceBracketedPaste = false,
  forceBracketedPasteForMultiline = false,
  terminalBracketedPasteMode = false,
  hasRichText = false,
  maxDirectBytes = TERMINAL_PASTE_DIRECT_MAX_BYTES,
  maxChunkBytes = TERMINAL_PASTE_CHUNK_MAX_BYTES,
  maxBytes = TERMINAL_PASTE_MAX_BYTES,
  measureYieldAfterCodeUnits,
  yieldToEventLoop
}: PlanTerminalPasteArgs): Promise<TerminalPastePlan> {
  const metadata = await measurePastePayloadMetadataWithYield(text, {
    stopAfterBytes: maxBytes,
    yieldAfterCodeUnits: measureYieldAfterCodeUnits,
    yieldToEventLoop
  })
  const payload: TerminalPastePayload = {
    plainText: text,
    source,
    byteLength: metadata.byteLength,
    lineCount: metadata.lineCount,
    hasRichText,
    hasControlSequences: metadata.hasControlSequences,
    lineEndingByteLength: metadata.lineEndingByteLength
  }
  const plannedByteLength = payload.byteLength
  const shouldChunk = plannedByteLength > maxDirectBytes
  const effectiveForceBracketedPaste =
    forceBracketedPaste || (forceBracketedPasteForMultiline && payload.lineCount > 1)
  const shouldBracketChunk = effectiveForceBracketedPaste || terminalBracketedPasteMode
  const mode = choosePasteMode({
    byteLength: plannedByteLength,
    forceBracketedPaste: effectiveForceBracketedPaste,
    shouldChunk,
    maxBytes
  })
  const plan: TerminalPastePlan = {
    target,
    payload,
    mode,
    newlinePolicy: mode === 'chunked' || mode === 'bracketed-terminal' ? 'terminal-cr' : 'preserve',
    runtimeKey: target.runtime.runtimeKey,
    ...(shouldChunk ? { maxChunkBytes } : {}),
    bracketed: mode === 'bracketed-terminal' || (mode === 'chunked' && shouldBracketChunk),
    redactedDiagnostic: '',
    ...(mode === 'reject' ? { rejectReason: 'payload-too-large' } : {})
  }
  return {
    ...plan,
    redactedDiagnostic: createRedactedPasteDiagnostic(plan)
  }
}

function choosePasteMode({
  byteLength,
  forceBracketedPaste,
  shouldChunk,
  maxBytes
}: {
  byteLength: number
  forceBracketedPaste: boolean
  shouldChunk: boolean
  maxBytes: number
}): TerminalPastePlan['mode'] {
  if (byteLength > maxBytes) {
    return 'reject'
  }
  if (shouldChunk) {
    return 'chunked'
  }
  return forceBracketedPaste ? 'bracketed-terminal' : 'direct'
}
