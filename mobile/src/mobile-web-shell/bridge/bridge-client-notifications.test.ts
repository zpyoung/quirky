import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BRIDGE_EXTERNAL_LINK_GRANT,
  BRIDGE_FAULT_GRANT,
  BRIDGE_LONG_EXTERNAL_LINK_GRANT,
  BRIDGE_NAVIGATE_BACK_NOTIFY,
  BRIDGE_PROTOCOL_VERSION
} from './bridge-envelope'
import { BRIDGE_MAX_MESSAGE_BYTES, utf8ByteLength } from './bridge-caps'
import {
  BRIDGE_HAPTICS_GRANT,
  BRIDGE_HAPTICS_KINDS,
  BRIDGE_HAPTICS_NOTIFY
} from './bridge-haptics-notify'
import { GRANTS, INIT, createPageClient } from './bridge-page-client-test-harness'
import type { BridgeRpcClient } from './bridge-rpc-client'

type Page = ReturnType<typeof createPageClient>

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function granted(native: string[], options?: Parameters<typeof createPageClient>[0]): Page {
  const page = createPageClient(options)
  page.deliver({ ...INIT, grants: { ...GRANTS, native } })
  return page
}

function notifyFrame(name: string, fields: Record<string, unknown> = {}) {
  return { v: BRIDGE_PROTOCOL_VERSION, type: 'notify', name, ...fields }
}

const EXTERNAL = 'https://example.com'
type Ask = (client: BridgeRpcClient) => boolean
const fault: Ask = (client) => client.notifyPageFault(new Error('the route threw'))
const navigateBack: Ask = (client) => client.notifyNavigateBack()
const externalLink: Ask = (client) => client.notifyExternalLink(EXTERNAL)
const haptics: Ask = (client) => client.notifyHaptics('selection')
const navigate: Ask = (client) => client.notifyNavigate('/h/host-a/tasks')

// a shell without the grant refuses the whole frame, so the caller has to hear false
describe('a gated notify against a shell that did not grant it', () => {
  it.each([
    ['a page fault, granted nothing', [], fault],
    ['navigate, granted nothing', [], navigate],
    ['navigate-back, granted no navigate', ['storage'], navigateBack],
    ['navigate-back, granted its own notify name', [BRIDGE_NAVIGATE_BACK_NOTIFY], navigateBack],
    ['externalLink, granted none', ['navigate', 'storage'], externalLink],
    ['a haptic, granted nothing', [], haptics],
    ['a haptic, granted the notify name instead of the token', [BRIDGE_HAPTICS_NOTIFY], haptics]
  ])('posts nothing for %s', (_name, native, ask) => {
    const page = granted(native)
    expect(ask(page.client)).toBe(false)
    expect(page.sent).toHaveLength(1)
  })

  it.each([
    ['a page fault', [BRIDGE_FAULT_GRANT], fault],
    ['navigate-back', ['navigate'], navigateBack],
    ['externalLink', [BRIDGE_EXTERNAL_LINK_GRANT], externalLink],
    ['a haptic', [BRIDGE_HAPTICS_GRANT], haptics]
  ])('answers false for %s after close rather than throwing', (_name, native, ask) => {
    const page = granted(native)
    page.client.close()
    expect(ask(page.client)).toBe(false)
    expect(page.frames().at(-1)).toEqual({ v: BRIDGE_PROTOCOL_VERSION, type: 'close' })
  })
})

describe('bridge client page faults', () => {
  it('posts the captured error once the shell has granted fault reporting', () => {
    const page = granted([BRIDGE_FAULT_GRANT])
    expect(fault(page.client)).toBe(true)
    expect(page.frames().at(-1)).toEqual(
      notifyFrame(BRIDGE_FAULT_GRANT, {
        error: { category: 'Error', message: 'the route threw', isRpcDeliveryUnknown: false }
      })
    )
  })

  it('answers false for a port that refused the frame, and reports it once', () => {
    const page = granted([BRIDGE_FAULT_GRANT], {
      send: () => {
        throw new Error('the channel is gone')
      }
    })
    expect(fault(page.client)).toBe(false)
    expect(page.diagnostics.map((diagnostic) => diagnostic.kind)).toContain('send-failed')
  })
})

// `useRouteHandoff` calls these uncaught inside a tap, so before init they answer and never throw
describe('the notify guard before init', () => {
  it('answers false for the grant-gated notifies and posts nothing', () => {
    const page = createPageClient()
    const before = page.sent.length
    expect(page.client.notifyNavigate('/h/host-1')).toBe(false)
    expect(navigateBack(page.client)).toBe(false)
    expect(externalLink(page.client)).toBe(false)
    expect(page.client.notifyStorageWrite('quirky:last-visited-worktree', 'value')).toBe(false)
    expect(fault(page.client)).toBe(false)
    expect(haptics(page.client)).toBe(false)
    expect(page.sent).toHaveLength(before)
  })

  it('posts the gated ones once the shell has granted them', () => {
    const page = granted(['navigate', 'storage'])
    expect(page.client.notifyNavigate('/h/host-1')).toBe(true)
    expect(page.frames().at(-1)).toEqual(notifyFrame('navigate', { href: '/h/host-1' }))
  })
})

describe('navigate-back', () => {
  it('posts under the navigate grant, with no target of its own', () => {
    const page = granted(['navigate'])
    expect(navigateBack(page.client)).toBe(true)
    expect(page.frames().at(-1)).toEqual(notifyFrame(BRIDGE_NAVIGATE_BACK_NOTIFY))
  })
})

describe('externalLink', () => {
  it.each([
    ['an allowed URL under its own grant', 'https://github.com/stablyai/orca', undefined],
    [
      'the URL the parser read, not the string the caller handed it',
      '  https://example.com/a\r\n  ',
      'https://example.com/a'
    ]
  ])('posts %s', (_name, input, posted) => {
    const page = granted([BRIDGE_EXTERNAL_LINK_GRANT])
    expect(page.client.notifyExternalLink(input)).toBe(true)
    expect(page.frames().at(-1)).toEqual(
      notifyFrame(BRIDGE_EXTERNAL_LINK_GRANT, { url: posted ?? input })
    )
  })

  it('posts long sign-in URLs only when the shell advertises the larger cap', () => {
    const url = `https://example.com/oauth?scope=${'a'.repeat(3_000)}`
    const old = granted([BRIDGE_EXTERNAL_LINK_GRANT])
    expect(old.client.notifyExternalLink(url)).toBe(false)
    expect(old.sent).toHaveLength(1)

    const page = granted([BRIDGE_EXTERNAL_LINK_GRANT, BRIDGE_LONG_EXTERNAL_LINK_GRANT])
    expect(page.client.notifyExternalLink(url)).toBe(true)
    expect(page.frames().at(-1)).toMatchObject({ name: BRIDGE_EXTERNAL_LINK_GRANT, url })
  })

  it('answers false for a scheme the grant does not cover, and posts nothing', () => {
    const page = granted([BRIDGE_EXTERNAL_LINK_GRANT])
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', '/h/host-a/tasks']) {
      expect(page.client.notifyExternalLink(url), url).toBe(false)
    }
    expect(page.sent).toHaveLength(1)
  })
})

describe('bridge client haptics', () => {
  it('posts one frame per kind, carrying the kind it was asked for', () => {
    const page = granted([BRIDGE_HAPTICS_GRANT])
    for (const kind of BRIDGE_HAPTICS_KINDS) {
      expect(page.client.notifyHaptics(kind), kind).toBe(true)
    }
    expect(page.frames().slice(1)).toEqual(
      BRIDGE_HAPTICS_KINDS.map((kind) => notifyFrame(BRIDGE_HAPTICS_NOTIFY, { kind }))
    )
  })
})

describe('the bytes a haptic spends', () => {
  it('costs well under a thousandth of the frame cap, whichever kind it is', () => {
    const page = granted([BRIDGE_HAPTICS_GRANT])
    const bytes = BRIDGE_HAPTICS_KINDS.map((kind) => {
      page.client.notifyHaptics(kind)
      return utf8ByteLength(page.sent.at(-1) ?? '')
    })
    expect(bytes).toEqual([77, 74, 72, 70, 73])
    expect(Math.max(...bytes) / BRIDGE_MAX_MESSAGE_BYTES).toBeLessThan(0.0002)
  })

  // the file explorer plays one per row
  it('costs a twelve-row scroll under a kilobyte, one frame per row', () => {
    const page = granted([BRIDGE_HAPTICS_GRANT])
    for (let row = 0; row < 12; row += 1) {
      haptics(page.client)
    }
    const scroll = page.sent.slice(1)
    expect(scroll).toHaveLength(12)
    expect(scroll.reduce((total, json) => total + utf8ByteLength(json), 0)).toBe(888)
  })
})
