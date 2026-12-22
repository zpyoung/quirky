import { describe, expect, it } from 'vitest'
import {
  BRIDGE_PAGE_CLIENT_ID,
  BridgePageClientIdentityUnavailableError,
  substituteBridgePageClientIdentity
} from './bridge-page-client-identity'
import {
  HARNESS_CLIENT_IDENTITY,
  harness,
  ID,
  OTHER,
  type Harness
} from '../bridge-host-test-harness'
import { bridgeId, clientFrame } from '../bridge-host-test-fakes'
import {
  createFakeBridgePortPair,
  PORT_PAIR_CLIENT_IDENTITY
} from './bridge-port-pair-test-harness'

const identitySubscribe = (id: string) =>
  clientFrame({
    type: 'subscribe',
    id,
    method: 'terminal.subscribe',
    params: {
      terminal: 'pty-1',
      client: { id: BRIDGE_PAGE_CLIENT_ID, type: 'mobile' },
      viewport: { cols: 80, rows: 24 }
    }
  })

const PLACEHOLDER = { id: BRIDGE_PAGE_CLIENT_ID, type: 'mobile' }
const DEVICE = 'device-token-a'
const UNAVAILABLE = 'bridge_client_identity_unavailable'

function request(
  bridge: Harness,
  id: string,
  method: string,
  fields: Record<string, unknown> = {}
): void {
  bridge.host.receive(clientFrame({ type: 'request', id, method, ...fields }))
}

describe('the placeholder a page claims', () => {
  it('is a fixed string, so a resent message fingerprints the same caller after a remount', () => {
    expect(BRIDGE_PAGE_CLIENT_ID).toBe('quirky-page-client')
  })

  it('becomes the device identity in both fields a page carries one in', () => {
    const device = { id: DEVICE, type: 'mobile' }
    expect(
      substituteBridgePageClientIdentity(
        { terminal: 'pty-1', client: PLACEHOLDER, mobileClient: PLACEHOLDER },
        DEVICE
      )
    ).toEqual({ terminal: 'pty-1', client: device, mobileClient: device })
  })

  it('leaves an id that is not the placeholder alone', () => {
    const params = { terminal: 'pty-1', client: { id: 'somebody-else', type: 'mobile' } }
    expect(substituteBridgePageClientIdentity(params, DEVICE)).toBe(params)
  })

  it('replays params that claim nothing byte-exact, by identity', () => {
    const params = { terminal: 'pty-1', viewport: { cols: 80, rows: 24 } }
    expect(substituteBridgePageClientIdentity(params, DEVICE)).toBe(params)
    expect(substituteBridgePageClientIdentity(undefined, DEVICE)).toBe(undefined)
    expect(substituteBridgePageClientIdentity(null, DEVICE)).toBe(null)
    const list = [{ client: { id: BRIDGE_PAGE_CLIENT_ID } }]
    expect(substituteBridgePageClientIdentity(list, DEVICE)).toBe(list)
  })

  it('refuses a placeholder the shell cannot resolve rather than reshaping the call', () => {
    expect(() =>
      substituteBridgePageClientIdentity({ terminal: 'pty-1', client: PLACEHOLDER }, null)
    ).toThrow(BridgePageClientIdentityUnavailableError)
  })

  it('lets a call that claims nothing through on a shell with no identity', () => {
    const params = { terminal: 'pty-1', viewport: { cols: 80, rows: 24 } }
    expect(substituteBridgePageClientIdentity(params, null)).toBe(params)
  })
})

describe('the shell substitutes on both doors to the client', () => {
  it('on a request, which is where terminal.send leaves', () => {
    const bridge = harness({ ready: true })
    const params = { terminal: 'pty-1', text: '\u001b[3;4R', inputKind: 'query-reply' }
    request(bridge, ID, 'terminal.send', { params: { ...params, client: PLACEHOLDER } })
    expect(bridge.client.requests[0]?.args[1]).toEqual({
      ...params,
      client: { id: HARNESS_CLIENT_IDENTITY, type: 'mobile' }
    })
  })

  it('on a stream start, which is where terminal.subscribe leaves', () => {
    const bridge = harness({ ready: true })
    bridge.host.receive(identitySubscribe(ID))
    expect(bridge.client.streams[0]?.params).toEqual({
      terminal: 'pty-1',
      client: { id: HARNESS_CLIENT_IDENTITY, type: 'mobile' },
      viewport: { cols: 80, rows: 24 }
    })
  })

  it('forwards the arity the page used, unchanged, when nothing claims the placeholder', () => {
    const bridge = harness({ ready: true })
    request(bridge, ID, 'status.get')
    request(bridge, OTHER, 'status.get', { params: { a: 1 } })
    request(bridge, bridgeId(3), 'status.get', { options: { timeoutMs: 50 } })
    expect(bridge.client.requests.map((sent) => sent.args)).toEqual([
      ['status.get'],
      ['status.get', { a: 1 }],
      ['status.get', undefined, { timeoutMs: 50 }]
    ])
  })

  it('refuses a stream start when the shell has no identity, opening none', () => {
    const bridge = harness({ ready: true, clientIdentity: null })
    bridge.host.receive(identitySubscribe(ID))
    expect(bridge.client.streams).toHaveLength(0)
    expect(bridge.last()).toMatchObject({
      type: 'error',
      id: ID,
      error: { code: UNAVAILABLE }
    })
  })

  it('refuses a request when the shell has no identity, sending none', () => {
    const bridge = harness({ ready: true, clientIdentity: null })
    request(bridge, ID, 'terminal.send', {
      params: { terminal: 'pty-1', client: PLACEHOLDER }
    })
    expect(bridge.client.requests).toHaveLength(0)
    expect(bridge.last()).toMatchObject({
      type: 'error',
      id: ID,
      error: { category: 'BridgePageClientIdentityUnavailableError', code: UNAVAILABLE }
    })
  })
})

describe('what the page hears when the shell has no identity', () => {
  const send = { terminal: 'pty-1', text: 'ls', client: PLACEHOLDER }

  it("rejects the page's own call, as an ordinary RPC failure naming the reason", async () => {
    const pair = createFakeBridgePortPair({ clientIdentity: null })
    await pair.flush()
    const settled = pair.client.sendRequest('terminal.send', send).then(
      () => null,
      (error: unknown) => error
    )
    await pair.flush()
    expect(await settled).toMatchObject({ code: UNAVAILABLE })
    expect(pair.rpc.requests).toHaveLength(0)

    // control: with an identity the same call does reach the desktop
    const served = createFakeBridgePortPair()
    await served.flush()
    void served.client.sendRequest('terminal.send', send)
    await served.flush()
    expect(served.rpc.requests).toHaveLength(1)
    expect(served.rpc.requests[0]?.args[1]).toMatchObject({
      client: { id: PORT_PAIR_CLIENT_IDENTITY, type: 'mobile' }
    })
  })
})
