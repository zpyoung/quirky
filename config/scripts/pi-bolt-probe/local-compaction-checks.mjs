import { isDeepStrictEqual } from 'node:util'
import { doesNotWork, hookGap, unsupported, works } from './check-outcomes.mjs'
import { readProbeLog } from './probe-run.mjs'

const PROMPTS = ['probe-old-prompt', 'probe-recent-prompt', 'probe-next-prompt']
const SUMMARY = 'probe-summary-text'
const SIGNED_BLOCK = { type: 'compaction', content: 'probe-signed-summary', signature: 'c2lnbmVk' }
const KEPT_SIGNATURE = 'a2VwdA=='

const thinking = {
  start: { type: 'thinking', thinking: '', signature: '' },
  deltas: [
    { type: 'thinking_delta', thinking: 'probe-thinking' },
    { type: 'signature_delta', signature: KEPT_SIGNATURE }
  ]
}

const sentText = (request) => JSON.stringify(request?.body.messages ?? [])

const nativeCompaction = {
  id: 'native-compaction',
  title: "Compaction by Pi's own summary",
  model: 'stand-in',
  async run(context) {
    const replies = ['probe-old-reply', 'probe-recent-reply'].map((text) => ({
      text: `${text} ${'filler '.repeat(60)}`
    }))
    let turn = 0
    const standin = await context.startStandin(({ body }) => {
      // a summary request offers no tools, unlike every request of the chat itself
      if (!body.tools) {
        return { text: SUMMARY }
      }
      turn += 1
      return replies[turn - 1] ?? { text: 'done' }
    })
    // no extension, so whatever happens here is the binary's own doing
    const piBolt = await context.startPiBolt({
      standin,
      extensionPath: null,
      settings: { compaction: { keepRecentTokens: 50 } }
    })
    await piBolt.prompt(PROMPTS[0])
    await piBolt.prompt(PROMPTS[1])
    await piBolt.request({ type: 'compact' })
    await piBolt.prompt(PROMPTS[2])

    const sent = sentText(standin.requests.at(-1))
    if (!sent.includes(SUMMARY) || !sent.includes(PROMPTS[2])) {
      return doesNotWork('the next request carries the summary', 'it was missing')
    }
    if ([PROMPTS[0], 'probe-old-reply'].some((text) => sent.includes(text))) {
      return doesNotWork('the summarized messages are left out', 'they were still sent')
    }
    return sent.includes('probe-recent-reply')
      ? works()
      : doesNotWork('the recent messages are kept', 'they were lost')
  }
}

/** Holds a chat whose second reply is a signed compaction, and returns the requests it made. */
async function chatWithSignedCompaction(context, options) {
  const replies = [
    { blocks: [thinking], text: 'probe-reply' },
    { blocks: [{ start: SIGNED_BLOCK, deltas: [] }], stopReason: 'compaction' }
  ]
  const standin = await context.startStandin(({ index }) => replies[index] ?? { text: 'done' })
  const piBolt = await context.startPiBolt({ standin, ...options })
  for (const prompt of PROMPTS) {
    await piBolt.prompt(prompt)
  }
  return standin.requests
}

const carriesBlock = (request) =>
  (request?.body.messages ?? []).some(
    ({ content }) =>
      Array.isArray(content) && content.some((block) => isDeepStrictEqual(block, SIGNED_BLOCK))
  )

const nativeSignedCompaction = {
  id: 'native-signed-compaction',
  title: 'Signed compaction by the binary itself',
  model: 'stand-in',
  async run(context) {
    const requests = await chatWithSignedCompaction(context, { extensionPath: null })
    if (!sentText(requests[2]).includes(PROMPTS[2])) {
      return doesNotWork(
        'the chat goes on after a signed compaction reply',
        'the next message was not sent'
      )
    }
    return carriesBlock(requests[2])
      ? works()
      : unsupported('the binary drops a signed compaction block, so only an extension can carry it')
  }
}

const extensionSignedCompaction = {
  id: 'extension-signed-compaction',
  title: 'Signed compaction through the extension',
  model: 'stand-in',
  async run(context) {
    const requests = await chatWithSignedCompaction(context, {
      config: {
        observeHooks: true,
        signedCompaction: { compactPrompt: PROMPTS[1], maxTokens: 1024 }
      }
    })
    const log = readProbeLog(context.workspace.logFile)
    const gap = hookGap(log, ['before_provider_request', 'provider_stream_event'])
    if (gap) {
      return gap
    }
    if (!requests[1]?.body.compaction) {
      return doesNotWork(
        'the extension turns a prompt into a summary request',
        'an ordinary request was sent'
      )
    }
    if (!carriesBlock(requests[2])) {
      return doesNotWork(
        'the extension puts the signed block back into the next request',
        'it was missing or changed'
      )
    }
    const sent = sentText(requests[2])
    if (sent.includes(PROMPTS[0])) {
      return doesNotWork('the summarized messages are left out', 'they were still sent')
    }
    return sent.includes(KEPT_SIGNATURE) && sent.includes(PROMPTS[2])
      ? works()
      : doesNotWork('the kept thinking and the new message are sent', 'one of them was missing')
  }
}

export const localCompactionChecks = [
  nativeCompaction,
  nativeSignedCompaction,
  extensionSignedCompaction
]
