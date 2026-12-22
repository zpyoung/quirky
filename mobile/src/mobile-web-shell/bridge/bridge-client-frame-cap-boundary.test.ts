import { describe, expect, it } from 'vitest'
import {
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_PENDING_REQUESTS,
  parseBridgeMessage,
  utf8ByteLength
} from './bridge-caps'
import { createFakeBridgePortPair } from './bridge-port-pair-test-harness'

/** Serialized length of a `git.status` request frame carrying `{"pad":""}`. */
const FRAME_OVERHEAD_BYTES = 96
/** Three bytes in UTF-8, one code unit in UTF-16. */
const WIDE_PAD = '漢'.repeat(250_000)

function macrotask(): Promise<unknown> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** Sends one request and reads what became of it, without waiting for an answer nobody sends. */
async function send(method: string, params: unknown) {
  const pair = createFakeBridgePortPair()
  await pair.flush()
  const before = pair.toShell.length
  let rejection: string | null = null
  void pair.client.sendRequest(method, params).catch((error: Error) => {
    rejection = error.name
  })
  await macrotask()
  return { rejection, posted: pair.toShell.slice(before), diagnostics: pair.diagnostics }
}

function refusalOf(frame: string): string | null {
  const read = parseBridgeMessage(frame, 'page-to-shell')
  return read.ok ? null : read.refusal
}

// the page's sender and the shell's reader must agree to the byte, or a caller waits forever
describe('the page frame cap at its boundary', () => {
  it('sends a frame of exactly the cap, which the reader accepts', async () => {
    const pad = 'x'.repeat(BRIDGE_MAX_MESSAGE_BYTES - FRAME_OVERHEAD_BYTES)
    const sent = await send('git.status', { pad })
    expect(sent.rejection).toBeNull()
    expect(sent.posted).toHaveLength(1)
    expect(sent.posted[0].length).toBe(BRIDGE_MAX_MESSAGE_BYTES)
    expect(refusalOf(sent.posted[0])).toBeNull()
    expect(sent.diagnostics).toEqual([])
  })

  it('refuses a frame one byte over it, which the reader would have dropped', async () => {
    const pad = 'x'.repeat(BRIDGE_MAX_MESSAGE_BYTES + 1 - FRAME_OVERHEAD_BYTES)
    const sent = await send('git.status', { pad })
    expect(sent.rejection).toBe('BridgeRequestOversizedError')
    expect(sent.posted).toEqual([])
    expect(sent.diagnostics.map((entry) => entry.kind)).toEqual(['send-oversized'])
    const overCap = JSON.stringify({ pad: 'x'.repeat(BRIDGE_MAX_MESSAGE_BYTES + 1) })
    expect(refusalOf(overCap)).toBe('oversized')
  })
})

describe('what the frame cap counts', () => {
  it('refuses a frame under the cap in code units and over it in bytes', async () => {
    expect(WIDE_PAD.length).toBeLessThan(BRIDGE_MAX_MESSAGE_BYTES)
    expect(utf8ByteLength(WIDE_PAD)).toBeGreaterThan(BRIDGE_MAX_MESSAGE_BYTES)
    const sent = await send('git.diff', { pad: WIDE_PAD })
    expect(sent.rejection).toBe('BridgeRequestOversizedError')
    expect(sent.posted).toEqual([])
    const frame = { v: 1, type: 'request', id: '0'.repeat(22), method: 'x', pad: WIDE_PAD }
    expect(refusalOf(JSON.stringify(frame))).toBe('oversized')
  })

  it('reports the byte count on the diagnostic, not the code-unit count', async () => {
    const [diagnostic] = (await send('git.diff', { pad: WIDE_PAD })).diagnostics
    expect(diagnostic?.kind).toBe('send-oversized')
    const reported = diagnostic?.kind === 'send-oversized' ? diagnostic.bytes : 0
    expect(reported).toBeGreaterThan(BRIDGE_MAX_MESSAGE_BYTES)
    expect(reported).toBeGreaterThan(WIDE_PAD.length * 2)
  })
})

// a throw escaping the post would skip the abandon and hold an in-flight slot for the page's life
describe('a request frame the page cannot serialize', () => {
  function cyclicParams(): Record<string, unknown> {
    const params: Record<string, unknown> = { worktree: 'id:wt-1' }
    params.self = params
    return params
  }

  /** How many requests the client still accepts, read by filling past the cap. */
  async function acceptedRequestCount(
    pair: ReturnType<typeof createFakeBridgePortPair>
  ): Promise<number> {
    const attempts = BRIDGE_MAX_PENDING_REQUESTS + 4
    const refusals: string[] = []
    for (let index = 0; index < attempts; index += 1) {
      void pair.client.sendRequest('git.status', { index }).catch((error: Error) => {
        refusals.push(error.name)
      })
    }
    await macrotask()
    return attempts - refusals.filter((name) => name === 'BridgeClientCapExceededError').length
  }

  it('rejects as a send failure and says so on the diagnostic channel', async () => {
    const pair = createFakeBridgePortPair()
    await pair.flush()
    await expect(pair.client.sendRequest('git.status', cyclicParams())).rejects.toMatchObject({
      name: 'BridgeSendFailedError'
    })
    expect(pair.diagnostics.map((entry) => entry.kind)).toEqual(['send-failed'])
    expect(pair.readToShell().filter((message) => message.type === 'request')).toEqual([])
  })

  it.each([
    ['gives the in-flight slot back, so the client is not one request poorer', true],
    ['accepts the same count on a client that sent no such frame', false]
  ])('%s', async (_name, sendsUnserializable) => {
    const pair = createFakeBridgePortPair()
    await pair.flush()
    if (sendsUnserializable) {
      void pair.client.sendRequest('git.status', cyclicParams()).catch(() => undefined)
    }
    expect(await acceptedRequestCount(pair)).toBe(BRIDGE_MAX_PENDING_REQUESTS)
  })
})
