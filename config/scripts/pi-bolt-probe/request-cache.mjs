export const bytes = (value) => (value === undefined ? 0 : Buffer.byteLength(JSON.stringify(value)))

/** A request in the order a prompt cache reads it: tools, system prompt, then messages. */
export function cacheBlocks({ tools = [], system = [], messages }) {
  const parts = [
    ...tools,
    ...(typeof system === 'string' ? [{ type: 'text', text: system }] : system),
    ...messages.flatMap(({ role, content }) =>
      (typeof content === 'string' ? [{ type: 'text', text: content }] : content).map((block) => ({
        role,
        ...block
      }))
    )
  ]
  return parts.map(({ cache_control: marked, ...block }) => ({
    text: JSON.stringify(block),
    marked: marked !== undefined
  }))
}

/** The bytes before the last cache mark of `previous` that `next` repeats unchanged. */
export function reusableBytes(previous, next) {
  let at = 0
  let reusable = 0
  for (const [index, block] of cacheBlocks(previous).entries()) {
    if (cacheBlocks(next)[index]?.text !== block.text) {
      break
    }
    at += Buffer.byteLength(block.text)
    reusable = block.marked ? at : reusable
  }
  return reusable
}
