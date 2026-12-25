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

/** The bytes two requests have in common from the start, which is all a cache without marks needs. */
function commonBytes(previous, next) {
  const later = cacheBlocks(next)
  const blocksBefore = cacheBlocks(previous)
  const changedAt = blocksBefore.findIndex(({ text }, at) => later[at]?.text !== text)
  return blocksBefore
    .slice(0, changedAt === -1 ? undefined : changedAt)
    .reduce((total, { text }) => total + Buffer.byteLength(text), 0)
}

/** What a cached byte costs beside one sent plainly, as providers with cache marks commonly charge. */
export const CACHE_WRITE = 1.25
export const CACHE_READ = 0.1

/** What the requests of one chat weigh, and how much of them a prompt cache can reuse. */
export function measured(bodies) {
  const sum = (count) => bodies.reduce((total, body, index) => total + count(body, index), 0)
  const best = (count) =>
    sum((body, index) => Math.max(0, ...bodies.slice(0, index).map((one) => count(one, body))))
  const cacheable = sum((body) =>
    cacheBlocks(body).reduce((total, { text }) => total + Buffer.byteLength(text), 0)
  )
  const reusable = best(reusableBytes)
  return {
    requests: bodies.length,
    firstRequestBytes: bytes(bodies[0]),
    lastRequestBytes: bytes(bodies.at(-1)),
    allRequestBytes: sum(bytes),
    reusableBytes: reusable,
    newBytes: cacheable - reusable,
    newBytesWithoutMarks: cacheable - best(commonBytes),
    weightedBytes: Math.round((cacheable - reusable) * CACHE_WRITE + reusable * CACHE_READ)
  }
}
