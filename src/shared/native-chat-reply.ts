export type NativeChatReply = { author: string | null; excerpt: string }

const OWN_HEADER = '> Replying to my earlier message:'
const AGENT_HEADER = /^> Replying to the earlier message from ([^\r\n]+):$/
const EXCERPT_LIMIT = 500

export function nativeChatReplyFor(text: string, author: string | null): NativeChatReply | null {
  const ownText = (readNativeChatReply(text)?.text ?? text).trim()
  if (!ownText) {
    return null
  }
  let length = 0
  let end = 0
  for (const char of ownText) {
    if (++length > EXCERPT_LIMIT) {
      return { author, excerpt: `${ownText.slice(0, end).trimEnd()}…` }
    }
    if (length < EXCERPT_LIMIT) {
      end += char.length
    }
  }
  return { author, excerpt: ownText }
}

// Keep the quote ordinary message text so older hosts and clients can store and display it.
export function withNativeChatReply(text: string, reply: NativeChatReply): string {
  const header = reply.author
    ? `> Replying to the earlier message from ${reply.author.replace(/[\r\n]+/g, ' ')}:`
    : OWN_HEADER
  const quote = reply.excerpt
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n')
  return `${header}\n${quote}\n\n${text}`
}

export function readNativeChatReply(text: string): (NativeChatReply & { text: string }) | null {
  if (!text.startsWith('> Replying to ')) {
    return null
  }
  const separator = /\r?\n\r?\n/.exec(text)
  const lines = (separator ? text.slice(0, separator.index) : text).split(/\r?\n/)
  const header = lines.shift()
  const author = header === OWN_HEADER ? null : AGENT_HEADER.exec(header ?? '')?.[1]
  if (author === undefined || lines.length === 0 || lines.some((line) => !line.startsWith('>'))) {
    return null
  }
  const excerpt = lines
    .map((line) => line.replace(/^> ?/, ''))
    .join('\n')
    .trim()
  return excerpt
    ? { author, excerpt, text: separator ? text.slice(separator.index + separator[0].length) : '' }
    : null
}

export function nativeChatReplyCommand(text: string): string | undefined {
  return /^\s*\/([^/\s]+)(?:\s|$)/.exec(text)?.[1]?.toLowerCase()
}
