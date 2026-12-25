/** Every block of a request's conversation, in order. */
export const blocks = ({ messages }) =>
  messages.flatMap(({ content }) =>
    typeof content === 'string' ? [{ type: 'text', text: content }] : content
  )

/** Makes the calls written after "call:" in a message, one request each, then answers. */
export function callsAsTold({ body }) {
  const all = blocks(body)
  const at = all.findLastIndex((block) => block.type === 'text' && /^(call:|say )/.test(block.text))
  if (at === -1 || !all[at].text.startsWith('call:')) {
    return { text: 'done' }
  }
  const calls = JSON.parse(all[at].text.slice('call:'.length))
  const answered = all.slice(at).filter(({ type }) => type === 'tool_result').length
  return answered < calls.length ? { toolCalls: [calls[answered]] } : { text: 'done' }
}

export const call = (name, input) => ({ name, input })
export const ask = (chat, ...calls) => chat.send(`call:${JSON.stringify(calls)}`)
