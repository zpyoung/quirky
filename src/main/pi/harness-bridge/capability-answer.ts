import type { z } from 'zod'
import {
  TOOL_SELECTION_LIMITS,
  type InvokeAnswer
} from '../../../shared/harness-bridge/tool-selection-contract'
import type { toolResult } from '../../../shared/plugins/plugin-tools'

const LIMIT = TOOL_SELECTION_LIMITS.answerBytes
/** The bridge sends the text inside JSON, which can double its quotes. */
const sentBytes = (text: string): number => Buffer.byteLength(JSON.stringify(text))

const REFUSED_NOW = new Set(['scope_denied', 'not_granted'])

/** A tool's own result as the text the model reads, cut where it would not fit the bridge. */
export function answerFromToolResult(result: z.infer<typeof toolResult>): InvokeAnswer {
  if (!result.ok) {
    return {
      kind: 'refused',
      reason: REFUSED_NOW.has(result.code) ? 'not-granted' : 'failed',
      message: result.message.slice(0, 1024)
    }
  }
  const whole = JSON.stringify(result.value)
  let text = whole
  for (let bytes = sentBytes(text); bytes > LIMIT; bytes = sentBytes(text)) {
    text = text.slice(0, Math.floor((text.length * LIMIT * 0.98) / bytes))
  }
  return {
    kind: 'result',
    text:
      text === whole
        ? text
        : `${text}\n[Cut: only the first ${text.length} of ${whole.length} characters. Ask for less.]`
  }
}
