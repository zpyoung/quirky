/** The text of an assistant message body from an agent session, or null when it has none. */
export function textOfMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) {
    return null
  }
  if (Reflect.get(body, 'kind') !== 'message' || Reflect.get(body, 'role') !== 'assistant') {
    return null
  }
  const blocks = Reflect.get(body, 'blocks')
  if (!Array.isArray(blocks)) {
    return null
  }
  const text = blocks
    .flatMap((block: unknown) =>
      typeof block === 'object' &&
      block !== null &&
      Reflect.get(block, 'type') === 'text' &&
      typeof Reflect.get(block, 'text') === 'string'
        ? [String(Reflect.get(block, 'text'))]
        : []
    )
    .join('\n')
  return text.length > 0 ? text : null
}
