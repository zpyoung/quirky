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

export const edit = (file, oldText, newText) =>
  call('edit', { path: file, edits: [{ oldText, newText }] })
export const write = (file, content) => call('write', { path: file, content })
export const shell = (command) => call('bash', { command })
/** `sed -i` takes other arguments on a Mac. */
export const swap = (from, to, ...files) => shell(`perl -pi -e s/${from}/${to}/ ${files.join(' ')}`)

/** Plays the steps a message spells out, each one or more calls in one answer. `between` runs in
 *  this process before a step, as a person at an editor would. */
export function playsSteps(between = {}) {
  return ({ body }) => {
    const all = blocks(body)
    const at = all.findLastIndex(({ type, text }) => type === 'text' && text.startsWith('steps:'))
    if (at === -1 || all.slice(at + 1).some(({ type, text }) => type === 'text' && text !== 'ok')) {
      return { text: 'done' }
    }
    const steps = JSON.parse(all[at].text.slice('steps:'.length))
    let answered = all.slice(at).filter(({ type }) => type === 'tool_result').length
    let step = 0
    while (step < steps.length && answered >= steps[step].length) {
      answered -= steps[step].length
      step += 1
    }
    between[step]?.()
    return step < steps.length ? { toolCalls: steps[step] } : { text: 'done' }
  }
}
export const does = (chat, ...steps) =>
  chat.send(`steps:${JSON.stringify(steps.map((step) => [step].flat()))}`)
