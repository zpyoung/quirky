import { open } from 'node:fs/promises'
import { z } from 'zod'

const TAIL_BYTES = 64 * 1024
const POLL_MS = 250
// Why: Claude writes the record only after the cancelled tool's process exits, measured at 3.2s.
const WAIT_MS = 10_000
// Why: Claude stamps the record with its own clock, which can trail main's Escape timestamp slightly.
const CLOCK_SLACK_MS = 500
const INTERRUPT_MARKER = '[Request interrupted by user'

/** Resolves true once Claude's transcript records a user interrupt at or after `escapeAt`.
 *  Claude writes this record on every cancel and on nothing else, so it confirms an Escape when the
 *  pane reports no live activity (Claude omits both OSC 7501 and title glyphs under
 *  CLAUDE_CODE_DISABLE_TERMINAL_TITLE). */
export async function waitForClaudeTranscriptInterrupt(
  transcriptPath: string,
  escapeAt: number,
  { waitMs = WAIT_MS, pollMs = POLL_MS }: { waitMs?: number; pollMs?: number } = {}
): Promise<boolean> {
  if (!transcriptPath.endsWith('.jsonl')) {
    return false
  }
  const deadline = Date.now() + waitMs
  while (true) {
    if (await transcriptTailHasInterrupt(transcriptPath, escapeAt - CLOCK_SLACK_MS)) {
      return true
    }
    if (Date.now() >= deadline) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}

async function transcriptTailHasInterrupt(path: string, notBefore: number): Promise<boolean> {
  let tail: string
  try {
    const file = await open(path, 'r')
    try {
      const { size } = await file.stat()
      const start = Math.max(0, size - TAIL_BYTES)
      const buffer = Buffer.alloc(size - start)
      await file.read(buffer, 0, buffer.length, start)
      tail = buffer.toString('utf8')
    } finally {
      await file.close()
    }
  } catch {
    return false
  }
  return tail.split('\n').some((line) => isInterruptRecord(line, notBefore))
}

const interruptRecordSchema = z.object({
  type: z.literal('user'),
  isSidechain: z.boolean().optional(),
  timestamp: z.string(),
  message: z.object({
    content: z.union([z.string(), z.array(z.object({ text: z.string().optional() }))])
  })
})

function isInterruptRecord(line: string, notBefore: number): boolean {
  if (!line.includes(INTERRUPT_MARKER)) {
    return false
  }
  let json: unknown
  try {
    json = JSON.parse(line)
  } catch {
    return false
  }
  const parsed = interruptRecordSchema.safeParse(json)
  if (!parsed.success || parsed.data.isSidechain === true) {
    return false
  }
  if (!(Date.parse(parsed.data.timestamp) >= notBefore)) {
    return false
  }
  const { content } = parsed.data.message
  const texts = typeof content === 'string' ? [content] : content.map((part) => part.text)
  return texts.some((text) => text?.startsWith(INTERRUPT_MARKER) === true)
}
