import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import { mountTree } from '../test-support/mounted-react'
import { hostNodes, press, textIn } from './mobile-native-chat-message-row.test-fixture'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { MobileNativeChatTurnBehavior } from './MobileNativeChatTurnBehavior'

const pair = { fromTree: 'a'.repeat(40), toTree: 'b'.repeat(40) }
const version = { generation: 'g', complete: true, capturedAt: 0 }
const READY = {
  state: 'ready',
  summary: '1 behavioral change.\n1. Retry limit changed: load in src/client.ts.',
  review: {
    basis: 'pinned-trees',
    before: version,
    after: version,
    partial: false,
    changes: [],
    omitted: 1,
    notCompared: 0
  }
}

let turns = 0

async function draw(
  answer: (params: Record<string, unknown>) => Record<string, unknown>,
  { turnBehavior = true }: { turnBehavior?: boolean } = {}
) {
  turns += 1
  const turnId = `turn-${turns}`
  const sendRequest = vi.fn(async (_method: string, params: Record<string, unknown>) => ({
    id: '1',
    ok: true,
    result: { version: 1, turnId, pair, ...answer(params) }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader calls only sendRequest; the rest of RpcClient is connection lifecycle it never touches.
  const client = { sendRequest } as unknown as RpcClient
  const renderer = mountTree(
    createElement(
      MobileNativeChatItemSourceContext.Provider,
      { value: { client, sessionId: 'session-1', turnBehavior } },
      createElement(MobileNativeChatTurnBehavior, {
        changes: {
          turnId,
          files: [{ path: 'src/client.ts', status: 'modified' }],
          review: { commandRan: false, otherWriters: [], reverted: [] },
          endedAt: 1,
          ...pair
        },
        disclosureKey: turnId,
        fontScale: 1
      })
    )
  )
  await act(async () => {})
  return {
    sendRequest,
    words: () => textIn(renderer.root).filter((text) => text !== ''),
    press: async () => {
      press(hostNodes(renderer.root, 'Pressable')[0]!)
      await act(async () => {})
    }
  }
}

it('compares only when asked, then tells it in the words of the host', async () => {
  const phone = await draw(({ start }) => ({ behavior: start ? READY : { state: 'idle' } }))
  expect(phone.words()).toEqual(['Check behavior'])

  await phone.press()

  expect(phone.sendRequest.mock.calls.map(([method, params]) => [method, params])).toEqual([
    ['agentSession.turnBehavior', expect.objectContaining({ pair, start: false })],
    ['agentSession.turnBehavior', expect.objectContaining({ pair, start: true })]
  ])
  expect(phone.words()).toEqual(['1 behavioral change', READY.summary])
})

it('ends with the requirements, until the host can’t be reached to check them again', async () => {
  vi.useFakeTimers()
  try {
    const text = 'Other requirements: 0 not met or partly met, 2 not verified.'
    let online = true
    const phone = await draw(() => {
      if (!online) {
        throw new Error('disconnected')
      }
      const requirements = { state: 'objective_needed', text }
      return { behavior: { ...READY, summary: `${READY.summary}\n${text}`, requirements } }
    })
    await phone.press()
    expect(phone.words()).toEqual(['1 behavioral change', `${READY.summary}\n${text}`])

    online = false
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(phone.words()).toEqual(['1 behavioral change', READY.summary])
  } finally {
    vi.useRealTimers()
  }
})

it('has the host try again after a failure', async () => {
  const phone = await draw(({ retry }) => ({
    behavior: retry ? READY : { state: 'unavailable', reason: 'failed' }
  }))
  expect(phone.words()).toEqual(["Couldn't compare behavior. Check again"])

  await phone.press()

  expect(phone.sendRequest.mock.calls.at(-1)?.[1]).toMatchObject({ start: true, retry: true })
  expect(phone.words()).toEqual(['1 behavioral change', READY.summary])
})

it('asks an older host nothing', async () => {
  const phone = await draw(() => ({ behavior: READY }), { turnBehavior: false })
  expect(phone.sendRequest).not.toHaveBeenCalled()
  expect(phone.words()).toEqual([])
})

it('draws nothing where it may not use the analyzer, or for other snapshots', async () => {
  const refused = await draw(() => ({ behavior: { state: 'unavailable', reason: 'not-enabled' } }))
  expect(refused.sendRequest).toHaveBeenCalledOnce()
  expect(refused.words()).toEqual([])
  const other = await draw(() => ({
    pair: { ...pair, toTree: 'c'.repeat(40) },
    behavior: READY
  }))
  expect(other.sendRequest).toHaveBeenCalledOnce()
  expect(other.words()).toEqual([])
})

it('says when a turn has nothing to compare', async () => {
  const phone = await draw(() => ({ behavior: { state: 'unavailable', reason: 'versions-gone' } }))
  expect(phone.words()).toEqual(["Behavioral changes can't be shown for this turn."])
})
