import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const phone = vi.hoisted(() => ({
  state: 'active',
  listeners: new Set<(state: string) => void>(),
  openLink: vi.fn<(url: string) => void>()
}))
vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    AppState: {
      get currentState() {
        return phone.state
      },
      addEventListener: (_event: string, listener: (state: string) => void) => {
        phone.listeners.add(listener)
        return { remove: () => phone.listeners.delete(listener) }
      }
    }
  })
)
vi.mock('lucide-react-native', async () =>
  (await import('../test-support/native-module-stubs')).lucideStub()
)
vi.mock('../platform/external-link', () => ({ openExternalLink: phone.openLink }))
vi.mock('../platform/accessibility-announcer', () => ({
  useAccessibilityAnnouncer: () => async () => true
}))
vi.mock('../host-screen/MobileHostToolControl', () => ({
  MobileHostToolControl: 'MobileHostToolControl'
}))

import { z } from 'zod'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState, RpcResponse } from '../transport/types'
import { MobileProjectResources } from './MobileProjectResources'

const PAGE = 2
const requestSchema = z.object({
  name: z.string(),
  input: z.object({
    query: z.string().optional(),
    cursor: z.string().optional(),
    id: z.string().optional()
  })
})
const value = (result: unknown) => rpcOk({ available: true, result: { ok: true, value: result } })
const refusal = (code: string) => rpcOk({ available: true, result: { ok: false, code } })
const revoked = () => rpcFail('scope_denied', 'scope_denied')

/** One host with one project. It only answers the two reads, so any other request fails the test. */
function projectHost(titles: string[], project = 'App') {
  const host = {
    titles,
    /** Answers the next request in place of the host. */
    next: null as null | (() => RpcResponse | Promise<RpcResponse>)
  }
  const summary = (title: string) => ({
    id: `res_${title}`,
    title,
    source: { kind: 'link' },
    shelf: null,
    health: { state: 'unknown', checkedAt: null },
    opens: 'web'
  })
  const client = rpcTestClient((method, params) => {
    if (method !== 'plugins.readProvider') {
      throw new Error(`A read-only view asked for ${method}`)
    }
    if (host.next) {
      const answer = host.next
      host.next = null
      return answer()
    }
    const { name, input } = requestSchema.parse(params)
    if (name === 'resources.detail') {
      const title = host.titles.find((one) => `res_${one}` === input.id)
      return title
        ? value({
            ...summary(title),
            url: `https://example.test/${title}`,
            text: null,
            note: null,
            uses: [],
            useCount: 0,
            nextCursor: null
          })
        : refusal('not_found')
    }
    const from = Number(input.cursor ?? 0)
    const end = from + PAGE
    return value({
      project,
      note: null,
      items: host.titles
        .slice(from, end)
        .map((title) => ({ ...summary(title), excerpt: null, uses: [], useCount: 0 })),
      total: host.titles.length,
      nextCursor: end < host.titles.length ? String(end) : null
    })
  })
  return Object.assign(host, {
    client,
    inputs: () =>
      client.sendRequest.mock.calls.map(([, params]) => requestSchema.parse(params).input)
  })
}
type Host = ReturnType<typeof projectHost>

const section = ({ client }: Host, connState: ConnectionState = 'connected') => (
  <MobileProjectResources
    client={client}
    connState={connState}
    workspace="folder:alpha"
    pluginsHostId="host-1"
  />
)
const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(300)
  })
async function open(host: Host) {
  const page = await mountTreeAsync(section(host))
  await settle()
  return page
}
const update = async (page: ReactTestRenderer, ...next: Parameters<typeof section>) => {
  await act(async () => page.update(section(...next)))
  await settle()
}
const texts = (page: ReactTestRenderer) =>
  page.root
    .findAll((node) => String(node.type) === 'Text')
    .map(({ props }) => [props.children].flat().join(''))
const press = async (page: ReactTestRenderer, text: string, times = 1) => {
  const { onPress } = page.root.findAll(
    (node) =>
      String(node.type) === 'Pressable' &&
      node.findAll(({ type, props }) => String(type) === 'Text' && props.children === text).length >
        0
  )[0]!.props
  await act(async () => {
    for (let index = 0; index < times; index += 1) {
      onPress()
    }
  })
  await settle()
}
const type = async (page: ReactTestRenderer, text: string) => {
  const field = page.root.find((node) => String(node.type) === 'TextInput')
  await act(async () => field.props.onChangeText(text))
  await settle()
}
const setAppState = async (state: string) => {
  await act(async () => {
    phone.state = state
    phone.listeners.forEach((listener) => listener(state))
  })
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  phone.state = 'active'
  phone.openLink.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
})

it('pages through everything, and starts over when a page is no longer valid', async () => {
  const host = projectHost(['One', 'Two', 'Three', 'Four', 'Five'])
  const page = await open(host)
  expect(texts(page)).toEqual(expect.arrayContaining(['App', 'One', 'Two', '2 of 5 shown']))
  await press(page, 'Load more')
  expect(texts(page)).toEqual(expect.arrayContaining(['Four', '4 of 5 shown']))

  host.next = () => refusal('invalid_cursor')
  host.titles = ['Zero', 'One']
  await press(page, 'Load more')
  expect(texts(page)).toEqual(expect.arrayContaining(['Zero', 'One', '2 of 2 shown']))
  expect(texts(page)).not.toContain('Two')
})

it('shows nothing it cannot vouch for when the connection drops during a page read', async () => {
  const host = projectHost(['One', 'Two', 'Three'])
  const page = await open(host)
  const late = deferredPromise<RpcResponse>()
  host.next = () => late.promise
  await press(page, 'Load more')
  await update(page, host, 'disconnected')
  expect(texts(page).some((text) => text.includes('unknown until this phone'))).toBe(true)
  expect(texts(page)).not.toContain('One')

  late.reject(new Error('Connection closed'))
  host.titles = ['Three']
  await update(page, host)
  expect(texts(page)).toEqual(expect.arrayContaining(['Three', '1 of 1 shown']))
  expect(host.inputs()).toEqual([{ query: '' }, { query: '', cursor: '2' }, { query: '' }])
})

it.each([
  ['an older host', () => rpcFail('Unknown method', 'method_not_found')],
  ['a host that takes no workspace', () => rpcFail('Invalid params', 'invalid_argument')],
  ['a project without the plugin', () => rpcOk({ available: false, reason: 'not_enabled' })],
  ['a project this phone may not read', revoked]
])('leaves the items as they were for %s', async (_name, answer) => {
  const host = projectHost(['One'])
  host.next = answer
  const page = await open(host)
  expect(page.toJSON()).toBeNull()
  await update(page, host, 'disconnected')
  expect(page.toJSON()).toBeNull()
})

it('keeps a search that the host refused, so it can be changed', async () => {
  const host = projectHost(['One'])
  const page = await open(host)
  host.next = () => refusal('invalid_argument')
  await type(page, '´')
  expect(texts(page)).toContain("Couldn't read this from the host.")
  expect(texts(page)).not.toContain('One')
  await type(page, 'one')
  expect(host.inputs().at(-1)).toEqual({ query: 'one' })
  expect(texts(page)).toContain('One')
})

it('reads a link again before it opens it, and opens it once', async () => {
  const host = projectHost(['One', 'Two'])
  const page = await open(host)
  await press(page, 'One')
  await press(page, 'Open in browser', 2)
  expect(phone.openLink.mock.calls).toEqual([['https://example.test/One']])

  host.titles = ['Two']
  await press(page, 'Open in browser')
  expect(phone.openLink).toHaveBeenCalledTimes(1)
  expect(texts(page)).toContain(
    "This resource was removed or isn't shared with this phone any more."
  )
  expect(texts(page)).not.toContain('https://example.test/One')
  await press(page, 'All project resources')
  expect(texts(page)).toEqual(expect.arrayContaining(['Two', '1 of 1 shown']))
})

it('clears the project once its owner stops sharing it', async () => {
  const host = projectHost(['One'])
  const page = await open(host)
  await press(page, 'One')
  host.next = revoked
  await press(page, 'Open in browser')
  expect(phone.openLink).not.toHaveBeenCalled()
  expect(texts(page)).toEqual([
    'Project resources',
    "This project's resources aren't shared with this phone any more."
  ])
})

it('never shows one host what another answered', async () => {
  const mac = projectHost(['Private plan'])
  const server = projectHost(['Runbook'])
  const page = await open(mac)
  const late = deferredPromise<RpcResponse>()
  mac.next = () => late.promise
  await press(page, 'Refresh')
  server.next = () => rpcFail('Unknown method', 'method_not_found')
  await update(page, server)
  expect(page.toJSON()).toBeNull()

  late.resolve(value({ project: 'App', note: null, items: [], total: 0, nextCursor: null }))
  await settle()
  expect(page.toJSON()).toBeNull()
})

it('starts over on another host, without what was opened or searched on the last one', async () => {
  const page = await open(projectHost(['Private plan']))
  await type(page, 'secret launch')
  await press(page, 'Private plan')
  const server = projectHost(['Runbook'])
  await update(page, server)
  expect(server.inputs()).toEqual([{ query: '' }])
  expect(texts(page)).toEqual(expect.arrayContaining(['Runbook', '1 of 1 shown']))
})

it('drops a read when the app leaves the screen, and reads again when it is back', async () => {
  const host = projectHost(['One'])
  const page = await open(host)
  const late = deferredPromise<RpcResponse>()
  host.next = () => late.promise
  await press(page, 'Refresh')
  await setAppState('background')
  late.resolve(revoked())
  await settle()
  expect(texts(page)).toContain('One')

  host.titles = ['Two']
  await setAppState('active')
  expect(texts(page)).toContain('Two')
  expect(texts(page)).not.toContain('One')
})
