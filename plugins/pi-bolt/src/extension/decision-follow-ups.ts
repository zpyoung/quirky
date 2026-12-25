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

const answerKey = (message: object, text: string): string =>
  `${'timestamp' in message ? String(message.timestamp) : ''}:${text}`

/** Puts what Quirky holds about an answer right behind the message that brought it. Nothing here is
 *  saved into the chat, and no other message, tool result or view is ever looked at. */
export function followUps(bridge: HarnessModuleBridge<'present'>): void {
  /** What each answer was given, so later requests repeat it word for word. */
  const given = new Map<string, string | null>()
  bridge.onTurnedOff(() => given.clear())

  const lookUp = async (text: string): Promise<string | null> => {
    try {
      const found = await bridge.request('answer', { text }, { timeoutMs: ANSWER_MS })
      return found.text
    } catch (error) {
      // A Quirky that knows no such request never asked anything through a report.
      return error instanceof HarnessBridgeError && error.code === 'unknown-message'
        ? null
        : NOT_CHECKED
    }
  }

  bridge.hook('context', async ({ messages }) => {
    // Checked once, before the agent acts on it: afterwards its own work has changed the files.
    const settledUntil = messages.findLastIndex((message) =>
      ['assistant', 'toolResult'].includes(String(roleOf(message)))
    )
    const built: object[] = []
    for (const [index, message] of messages.entries()) {
      built.push(message)
      const text = userText(message)
      const start = text.indexOf(ANSWER_START)
      if (start === -1) {
        continue
      }
      const key = answerKey(message, text)
      if (!given.has(key) && index > settledUntil) {
        given.set(key, await lookUp(text.slice(start, start + LOOKED_UP)))
      }
      const told = given.get(key)
      if (told) {
        built.push({ role: 'user', content: [{ type: 'text', text: told }], timestamp: 0 })
      }
    }
    return built.length > messages.length ? { messages: built } : undefined
  })
}
