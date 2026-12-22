import { describe, expect, it, vi } from 'vitest'
import { BRIDGE_PROTOCOL_VERSION } from './bridge-envelope'
import { BRIDGE_BACK_CLAIM_NOTIFY } from './bridge-page-back'
import { createFakeBridgePortPair, type BridgePortPair } from './bridge-port-pair-test-harness'
import type { FakeRpcClient } from '../bridge-host-test-fakes'

async function opened(): Promise<BridgePortPair<FakeRpcClient>> {
  const pair = createFakeBridgePortPair()
  await pair.flush()
  return pair
}

function notifies(pair: BridgePortPair<FakeRpcClient>): string[] {
  return pair
    .readToShell()
    .filter((frame) => frame.type === 'notify')
    .map((frame) => frame.name)
}

async function claimed(take: () => boolean = () => true) {
  const pair = await opened()
  const release = pair.client.claimBack(take)
  await pair.flush()
  return { pair, release }
}

async function reask(pair: BridgePortPair<FakeRpcClient>): Promise<void> {
  pair.host.receive(JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'ready' }))
  await pair.flush()
}

async function press(pair: BridgePortPair<FakeRpcClient>): Promise<void> {
  expect(pair.host.sendBack()).toBe(true)
  await pair.flush()
}

describe('a Back press crossing from the shell to the page', () => {
  it('reaches the consumer the page claimed with', async () => {
    const took = vi.fn(() => true)
    const { pair } = await claimed(took)
    expect(pair.backClaims).toEqual([true])
    await press(pair)
    expect(took).toHaveBeenCalledTimes(1)
    expect(notifies(pair)).toEqual([BRIDGE_BACK_CLAIM_NOTIFY])
  })

  it('tells the shell when the last consumer lets go, so the key goes back to the navigator', async () => {
    const { pair, release } = await claimed()
    release()
    await pair.flush()
    expect(pair.backClaims).toEqual([true, false])
  })

  it('hands a press nothing took back as a navigate-back, and says so on the page', async () => {
    const { pair, release } = await claimed()
    release()
    await pair.flush()
    await reask(pair)
    await press(pair)
    expect(pair.backPops).toEqual(['popped'])
    expect(pair.diagnostics).toContainEqual({ kind: 'back-unclaimed' })
  })

  it('says the claim again on the init that answers a re-asked ready', async () => {
    const { pair } = await claimed()
    expect(pair.backClaims).toEqual([true])
    await reask(pair)
    expect(pair.backClaims).toEqual([true, false, true])
  })

  it('says nothing again when this document is holding nothing', async () => {
    const pair = await opened()
    await reask(pair)
    expect(notifies(pair)).toEqual([])
    expect(pair.backClaims).toEqual([])
  })

  it('gives the key back when the page client closes', async () => {
    const { pair } = await claimed()
    pair.client.close()
    await pair.flush()
    expect(pair.backClaims).toEqual([true, false])
  })
})

describe('the Back lane with no negotiation', () => {
  it('hands a press to any page it serves, whose ready declares nothing', async () => {
    const pair = await opened()
    await reask(pair)
    const before = pair.toPage.length
    expect(pair.host.sendBack()).toBe(true)
    await pair.flush()
    expect(pair.toPage.length).toBe(before + 1)
  })

  it('posts the claim to the shell with nothing offered in init', async () => {
    const { pair } = await claimed()
    expect(notifies(pair)).toEqual([BRIDGE_BACK_CLAIM_NOTIFY])
    expect(pair.backClaims).toEqual([true])
  })
})
