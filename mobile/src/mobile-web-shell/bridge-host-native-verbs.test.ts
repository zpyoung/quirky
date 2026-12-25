import { describe, expect, it, vi } from 'vitest'
import { initOf, notify, request } from './bridge-host-exchange.test-fixture'
import { ID, harness, type Harness } from './bridge-host-test-harness'
import { bridgeId, clientFrame, flushBridge } from './bridge-host-test-fakes'
import { BRIDGE_MAX_PENDING_REQUESTS } from './bridge/bridge-caps'
import { BRIDGE_LONG_EXTERNAL_LINK_GRANT } from './bridge/bridge-envelope'

const READ = 'native.clipboard.read'
const TEXT = { mime: 'text' }
const VERB_CODE = /^native_verb_/

async function ask(bridge: Harness, method: string, params?: unknown): Promise<void> {
  request(bridge, ID, method, params === undefined ? {} : { params })
  await flushBridge()
}

function subscribe(bridge: Harness, method: string): void {
  bridge.host.receive(clientFrame({ type: 'subscribe', id: ID, method, params: {} }))
}

/** A chunked reply has no `payload`, so this narrows on the field and not on `type` alone. */
function replyPayload(bridge: Harness): Record<string, unknown> | null {
  const frame = bridge.last()
  return frame.type === 'reply' && 'payload' in frame ? frame.payload : null
}

function refusal(bridge: Harness): { code?: unknown; message: string } | null {
  const frame = bridge.last()
  return frame.type === 'error' ? { code: frame.error.code, message: frame.error.message } : null
}

function replied(result: unknown) {
  return { id: ID, ok: true, result }
}

/** Streams count too: a `subscribe` reaches the desktop by another door than `requests`. */
function reachedTheDesktop(bridge: Harness): unknown[] {
  return [...bridge.client.requests, ...bridge.client.streams]
}

describe('a native method on a frame that is not a request', () => {
  it.each([READ, 'native.dictation.listen'])('opens no desktop stream for %s', (method) => {
    const bridge = harness({ ready: true })
    subscribe(bridge, method)
    expect(reachedTheDesktop(bridge)).toEqual([])
    expect(refusal(bridge)?.code).toMatch(VERB_CODE)
  })

  it('names the collision, not the fence, when the id is one already in flight', async () => {
    const bridge = harness({ serveNativeVerb: () => new Promise(() => {}), ready: true })
    request(bridge, ID, READ, { params: TEXT })
    subscribe(bridge, READ)
    await flushBridge()
    expect(refusal(bridge)?.message).toContain('already in flight')
    expect(reachedTheDesktop(bridge)).toEqual([])
  })
})

describe('a request before the page has asked for a session', () => {
  it.each([
    ['a forwarded method', 'status.get', undefined],
    ['a native verb, before the table is even read', READ, TEXT]
  ])('refuses %s', async (_name, method, params) => {
    const bridge = harness()
    await ask(bridge, method, params)
    expect(reachedTheDesktop(bridge)).toEqual([])
    expect(bridge.clipboardWrites).toEqual([])
    expect(refusal(bridge)?.message).toContain('before-ready')
  })

  // a client swap rebuilds the host under a live page, which never re-handshakes
  it('serves a session that handshook with the host this one replaced', async () => {
    const bridge = harness({ sessionEstablished: true, clipboardText: 'still mine' })
    await ask(bridge, READ, TEXT)
    expect(replyPayload(bridge)).toEqual(replied({ value: 'still mine' }))
  })

  it('serves a stream for such a session too, since the rule is the session and not the frame', () => {
    const bridge = harness({ sessionEstablished: true })
    subscribe(bridge, 'x.sub')
    expect(bridge.client.streams).toHaveLength(1)
  })

  it('refuses a stream on a session that never handshook', () => {
    const bridge = harness()
    subscribe(bridge, 'x.sub')
    expect(bridge.client.streams).toEqual([])
    expect(refusal(bridge)?.message).toContain('before-ready')
  })
})

describe('a native method the page asks for', () => {
  it('is answered by the shell, never forwarded, and carries no _meta', async () => {
    const bridge = harness({ clipboardText: 'from the pasteboard', ready: true })
    await ask(bridge, READ, TEXT)
    expect(reachedTheDesktop(bridge)).toEqual([])
    const payload = replyPayload(bridge)
    expect(payload).toEqual(replied({ value: 'from the pasteboard' }))
    expect(payload !== null && Object.hasOwn(payload, '_meta')).toBe(false)
  })

  it('writes the text it was handed and answers whether it landed', async () => {
    const bridge = harness({ ready: true })
    await ask(bridge, 'native.clipboard.write', { mime: 'text', value: 'copied' })
    expect(bridge.clipboardWrites).toEqual(['copied'])
    expect(reachedTheDesktop(bridge)).toEqual([])
    expect(replyPayload(bridge)).toEqual(replied({ written: true }))
  })

  it.each([
    ['a verb this shell has no row for', 'native.dictation.start', {}],
    ['params the verb does not take', 'native.clipboard.write', TEXT]
  ])('refuses %s, before anything is forwarded', async (_name, method, params) => {
    const bridge = harness({ ready: true })
    await ask(bridge, method, params)
    expect(reachedTheDesktop(bridge)).toEqual([])
    expect(refusal(bridge)?.code).toMatch(VERB_CODE)
  })

  it('opens only PDFs, so the page cannot have the shell download and hand off other files', async () => {
    const bridge = harness({ ready: true })
    for (const relativePath of ['notes.docx', 'archive.pdf.zip', 'pdf']) {
      await ask(bridge, 'native.pdf.view', { action: 'open', worktreeId: 'w', relativePath })
      expect(refusal(bridge)?.code, relativePath).toBe('native_verb_params')
    }
    expect(reachedTheDesktop(bridge)).toEqual([])
  })

  it('hands only a named host tool to the native shell, never to a remote RPC', async () => {
    const opened: unknown[] = []
    const bridge = harness({
      ready: true,
      routeGrants: ['native.host.tool'],
      serveNativeVerb: async (_verb, params) => {
        opened.push(params)
        return { opened: true }
      }
    })
    await ask(bridge, 'native.host.tool', { tool: 'mcp', hostId: 'other' })
    expect(refusal(bridge)?.code).toBe('native_verb_params')
    await ask(bridge, 'native.host.tool', { tool: 'mcp' })
    expect(opened).toEqual([{ tool: 'mcp' }])
    expect(reachedTheDesktop(bridge)).toEqual([])
  })

  it('takes the place of a plugin panel, and no panel for another tool', async () => {
    const serveNativeVerb = vi.fn(async () => ({ opened: true }))
    const bridge = harness({ ready: true, routeGrants: ['native.host.tool'], serveNativeVerb })
    const panel = {
      pluginKey: 'quirky.code-intelligence',
      panelId: 'explorer',
      slotId: 'explorer-workspace',
      projectKey: 'project:app',
      resourceId: 'context:1'
    }
    await ask(bridge, 'native.host.tool', { tool: 'mcp', panel })
    expect(refusal(bridge)?.code).toBe('native_verb_params')
    expect(serveNativeVerb).not.toHaveBeenCalled()
    await ask(bridge, 'native.host.tool', { tool: 'plugins', panel })
    expect(serveNativeVerb).toHaveBeenCalledExactlyOnceWith('native.host.tool', {
      tool: 'plugins',
      panel
    })
  })

  it('refuses a result the verb does not declare, rather than passing it to the page', async () => {
    const bridge = harness({
      serveNativeVerb: () => Promise.resolve({ nonsense: 1 }),
      ready: true
    })
    await ask(bridge, READ, TEXT)
    expect(reachedTheDesktop(bridge)).toEqual([])
    expect(refusal(bridge)?.code).toMatch(VERB_CODE)
    expect(replyPayload(bridge)).toBeNull()
  })

  // a handler message could hold what it just read, and the error frame is not a result
  it('turns a rejecting handler into an error frame that carries none of its message', async () => {
    const secret = 'sk-live-not-for-the-page'
    const bridge = harness({
      serveNativeVerb: () => Promise.reject(new Error(secret)),
      ready: true
    })
    await ask(bridge, READ, TEXT)
    expect(reachedTheDesktop(bridge)).toEqual([])
    expect(refusal(bridge)).not.toBeNull()
    expect(JSON.stringify(bridge.posted)).not.toContain(secret)
  })

  it('takes a slot each, so the one over the cap is refused like any other request', async () => {
    const bridge = harness({ serveNativeVerb: () => new Promise(() => {}), ready: true })
    const read = (index: number): void => request(bridge, bridgeId(index), READ, { params: TEXT })
    for (let index = 1; index <= BRIDGE_MAX_PENDING_REQUESTS; index += 1) {
      read(index)
    }
    expect(bridge.frames()).toEqual([expect.objectContaining({ type: 'init' })])
    read(BRIDGE_MAX_PENDING_REQUESTS + 1)
    expect(refusal(bridge)?.message).toContain(`over ${BRIDGE_MAX_PENDING_REQUESTS} requests`)
    await flushBridge()
    expect(reachedTheDesktop(bridge)).toEqual([])
  })

  it('settles a cancelled native request the way a forwarded one settles, with no late reply', async () => {
    let resolveLate: (value: unknown) => void = () => {}
    const late = new Promise<unknown>((resolve) => {
      resolveLate = resolve
    })
    const bridge = harness({ serveNativeVerb: () => late, ready: true })
    request(bridge, ID, READ, { params: TEXT })
    bridge.host.receive(clientFrame({ type: 'cancel', id: ID, target: 'request' }))
    const afterCancel = bridge.frames().length
    resolveLate({ value: 'too late' })
    await flushBridge()
    expect(bridge.frames()).toHaveLength(afterCancel)
    expect(reachedTheDesktop(bridge)).toEqual([])
  })

  it('refuses a read the page could never receive, rather than truncating it', async () => {
    const bridge = harness({ clipboardText: 'a'.repeat(9 * 1024 * 1024), ready: true })
    await ask(bridge, READ, TEXT)
    expect(reachedTheDesktop(bridge)).toEqual([])
    expect(refusal(bridge)?.message).toContain('reply-too-large')
  })
})

describe('grants scoped to the route the page was opened for', () => {
  const navigationOnly = ['navigate', 'storage'] as const

  it('adds only the declared route grants to the protocol grants', () => {
    const bridge = harness({ routeGrants: navigationOnly, ready: true })
    expect(initOf(bridge).grants.native).toEqual([
      'fault',
      'rpcEnvelope',
      BRIDGE_LONG_EXTERNAL_LINK_GRANT,
      'navigate',
      'storage'
    ])
  })

  it('refuses a verb that route never asked for', async () => {
    const bridge = harness({ routeGrants: navigationOnly, ready: true })
    await ask(bridge, READ, TEXT)
    expect(reachedTheDesktop(bridge)).toEqual([])
    expect(refusal(bridge)?.code).toBe('native_verb_ungranted')
  })

  it('serves it for a route that did ask', async () => {
    const bridge = harness({
      routeGrants: [...navigationOnly, READ],
      clipboardText: 'granted',
      ready: true
    })
    await ask(bridge, READ, TEXT)
    expect(replyPayload(bridge)).toEqual(replied({ value: 'granted' }))
  })

  it('refuses a notify that route never asked for, under the protocol name', () => {
    const bridge = harness({ routeGrants: ['storage'], ready: true })
    notify(bridge, 'externalLink', { url: 'https://example.com/' })
    expect(bridge.externalLinks).toEqual([])
    expect(bridge.diagnostics).toContainEqual({
      kind: 'notify-refused',
      name: 'externalLink',
      why: 'ungranted'
    })
  })
})
