import { HarnessBridgeError, type HarnessModuleBridge } from '@quirky/plugin-sdk/harness-bridge'

const ANSWER_MS = 4_000
/** How Quirky begins the message that carries an answer. It only says when to ask Quirky. */
const ANSWER_START = 'My answer to "'
const LOOKED_UP = 16_000
const NOT_CHECKED =
  'Quirky could not check the answer above: it can’t say whether files changed since the report was shown. Do only what the user chose, and ask them once in ordinary text before you change anything.'

const roleOf = (message: object): unknown => ('role' in message ? message.role : undefined)

function textOf(part: unknown): string {
  return typeof part === 'object' &&
    part !== null &&
    'text' in part &&
    typeof part.text === 'string'
    ? part.text
    : ''
}

function userText(message: object): string {
  if (roleOf(message) !== 'user' || !('content' in message)) {
    return ''
  }
  const { content } = message
  return Array.isArray(content) ? content.map(textOf).join('\n') : String(content)
}

const writtenAt = (message: object): number | null =>
  'timestamp' in message && typeof message.timestamp === 'number' ? message.timestamp : null

/** Puts what Quirky holds about an answer right behind the message that brought it. Nothing here is
 *  saved into the chat, and no other message, tool result or view is ever looked at. */
export function followUps(bridge: HarnessModuleBridge<'present'>): void {
  /** What each answer was given, so later requests repeat it word for word. Quirky keeps it too, for
   *  when this program starts again. */
  const given = new Map<string, string | null>()
  bridge.onTurnedOff(() => given.clear())

  const recordFor = async (message: object, workedSince: boolean): Promise<string | null> => {
    const text = userText(message)
    const start = text.indexOf(ANSWER_START)
    if (start === -1) {
      return null
    }
    const at = writtenAt(message)
    const key = `${at}:${text}`
    const known = given.get(key)
    if (known !== undefined) {
      return known
    }
    const params = { text: text.slice(start, start + LOOKED_UP), at, workedSince }
    let told: string | null
    try {
      told = (await bridge.request('answer', params, { timeoutMs: ANSWER_MS })).text
    } catch (error) {
      // A Quirky that knows no such request never asked anything through a report.
      const neverAsked = error instanceof HarnessBridgeError && error.code === 'unknown-message'
      if (workedSince && !neverAsked) {
        // Quirky may still have what it said then, so the next request asks again.
        return NOT_CHECKED
      }
      told = neverAsked ? null : NOT_CHECKED
    }
    given.set(key, told)
    return told
  }

  bridge.hook('context', async ({ messages }) => {
    // An answer is checked once, before the agent acts on it: its own work changes the files.
    const workedUntil = messages.findLastIndex((message) =>
      ['assistant', 'toolResult'].includes(String(roleOf(message)))
    )
    const records = await Promise.all(
      messages.map((message, index) => recordFor(message, index < workedUntil))
    )
    return records.some(Boolean)
      ? {
          messages: messages.flatMap((message, index) => {
            const text = records[index]
            return text
              ? [message, { role: 'user', content: [{ type: 'text', text }], timestamp: 0 }]
              : [message]
          })
        }
      : undefined
  })
}
