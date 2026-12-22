import { describe, expect, it } from 'vitest'
import { notify } from './bridge-host-exchange.test-fixture'
import { clientFrame } from './bridge-host-test-fakes'
import { harness, type Harness } from './bridge-host-test-harness'
import { BRIDGE_BACK_CLAIM_NOTIFY, BRIDGE_BACK_FRAME } from './bridge/bridge-page-back'

function claim(bridge: Harness, claimed = true): void {
  notify(bridge, BRIDGE_BACK_CLAIM_NOTIFY, { claimed })
}

function ready(bridge: Harness): void {
  bridge.host.receive(clientFrame({ type: 'ready' }))
}

function close(bridge: Harness): void {
  bridge.host.receive(clientFrame({ type: 'close' }))
}

function claimedPage(): Harness {
  const bridge = harness({ ready: true })
  claim(bridge)
  return bridge
}

function rebuiltHost(): Harness {
  return harness({ sessionBack: { claimed: true }, sessionEstablished: true })
}

describe('the claim a host holds on the device Back key', () => {
  it('carries the page taking the key and letting it go, and says neither twice', () => {
    const bridge = claimedPage()
    claim(bridge)
    claim(bridge, false)
    expect(bridge.backClaims).toEqual([true, false])
  })

  // a claim kept past its document would hand Back to a page that does nothing with it
  it.each([
    ['the next document saying ready', ready],
    ['the page closing', close]
  ])('drops it on %s', (_name, end) => {
    const bridge = claimedPage()
    end(bridge)
    expect(bridge.backClaims).toEqual([true, false])
  })

  // a client swap rebuilds the host under a live page, so the claim is the session's
  it('reports nothing when the host itself ends: the claim belongs to the session', () => {
    const bridge = claimedPage()
    bridge.host.dispose()
    expect(bridge.backClaims).toEqual([true])
  })

  it('hands what the session established to the host that takes over from it', () => {
    const bridge = claimedPage()
    bridge.host.dispose()
    expect(bridge.host.readSessionBack()).toEqual({ claimed: true })
  })

  it('takes that seed without announcing a claim the screen never heard go', () => {
    const rebuilt = rebuiltHost()
    expect(rebuilt.backClaims).toEqual([])
    expect(rebuilt.host.sendBack()).toBe(true)
    expect(rebuilt.last()).toEqual({ v: 1, type: BRIDGE_BACK_FRAME })
  })

  it('lets the next document reset a carried claim, so the seed is not a latch', () => {
    const rebuilt = rebuiltHost()
    ready(rebuilt)
    expect(rebuilt.backClaims).toEqual([false])
  })

  it('says nothing on a document that never claimed, so a drop is always a real one', () => {
    const bridge = harness({ ready: true })
    close(bridge)
    bridge.host.dispose()
    expect(bridge.backClaims).toEqual([])
  })

  it('refuses a claim from a page that has not asked for a session yet', () => {
    const bridge = harness()
    claim(bridge)
    expect(bridge.backClaims).toEqual([])
    expect(bridge.diagnostics).toContainEqual({
      kind: 'notify-refused',
      name: BRIDGE_BACK_CLAIM_NOTIFY,
      why: 'before-ready'
    })
  })
})

describe('handing one press to the page', () => {
  it('posts a back frame to a page that said it takes one', () => {
    const bridge = harness({ ready: true })
    expect(bridge.host.sendBack()).toBe(true)
    expect(bridge.last()).toEqual({ v: 1, type: BRIDGE_BACK_FRAME })
  })

  it.each([
    ['between documents, when the view belongs to no page', close],
    ['once the host is disposed', (bridge: Harness) => bridge.host.dispose()]
  ])('sends nothing %s', (_name, end) => {
    const bridge = harness({ ready: true })
    end(bridge)
    expect(bridge.host.sendBack()).toBe(false)
  })
})
