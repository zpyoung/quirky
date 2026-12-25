import { createElement, useEffect, useImperativeHandle, type Ref } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { ConnectionState } from '../transport/types'
import { MobilePluginPanels } from './MobilePluginPanels'

const phone = vi.hoisted((): { client: unknown; documents: number; delivered: string[] } => ({
  client: null,
  documents: 0,
  delivered: []
}))
vi.mock('../transport/host-client-hooks', () => ({
  useHostClient: () => ({ client: phone.client, clientId: 'phone', state: 'connected' })
}))

type WebViewProps = { ref?: Ref<unknown> } & Record<string, unknown>
function WebView({ ref }: WebViewProps) {
  useImperativeHandle(ref, () => ({
    injectJavaScript: (script: string) => phone.delivered.push(script)
  }))
  useEffect(() => {
    phone.documents++
  }, [])
  return null
}
vi.mock('react-native-webview', () => ({
  WebView: (props: WebViewProps) => createElement(WebView, props)
}))

const HTML = '<h1>Runs</h1>'
const TOKENS = ['a'.repeat(43), 'b'.repeat(43)]

/** A host that gives each opened panel its own session, and forgets it with the connection. */
function panelHost() {
  let state: ConnectionState = 'connected'
  let html = HTML
  const listeners = new Set<(next: ConnectionState) => void>()
  const opened: { handle: string; emit: (frame: unknown) => void }[] = []
  const actions: unknown[] = []
  const client = rpcTestClient((method, params) => {
    if (method === 'plugins.mobile.catalog') {
      const panel = { pluginKey: 'lab.flows', pluginName: 'Flows', id: 'main', title: 'Flows' }
      return rpcOk([panel])
    }
    if (method === 'plugins.mobile.panelRead') {
      return rpcOk({ offset: 0, text: html })
    }
    if (method === 'plugins.mobile.panelAction') {
      actions.push(params)
      return rpcOk({ outcome: { ok: true, value: null } })
    }
    return rpcOk({ closed: true })
  })
  client.getState.mockImplementation(() => state)
  client.onStateChange.mockImplementation((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  })
  client.subscribe.mockImplementation((_method, params, emit) => {
    opened.push({ handle: String(Reflect.get(Object(params), 'handle')), emit })
    emit({ type: 'ready', length: html.length, sessionToken: TOKENS[opened.length - 1] })
    return () => {}
  })
  return {
    client,
    opened,
    actions,
    serve: (next: string) => {
      html = next
    },
    setState: (next: ConnectionState) =>
      act(async () => {
        state = next
        for (const listener of listeners) {
          listener(next)
        }
      })
  }
}

const documentsShown = (tree: ReactTestRenderer) => tree.root.findAllByType(WebView)
const said = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON())

let host: ReturnType<typeof panelHost>
beforeEach(() => {
  phone.documents = 0
  phone.delivered = []
  host = panelHost()
  phone.client = host.client
})

async function openPanel(): Promise<ReactTestRenderer> {
  const tree = await mountTreeAsync(
    createElement(MobilePluginPanels, { hostId: 'laptop', dismiss: () => {} })
  )
  const item = tree.root.findAll(
    (node) =>
      Object.is(node.type, 'Pressable') &&
      node.findAll((child) => child.children.includes('Flows')).length > 0
  )[0]
  await act(async () => item!.props.onPress())
  return tree
}

async function pressIn(tree: ReactTestRenderer): Promise<void> {
  const { source, onMessage } = documentsShown(tree)[0]!.props
  const nonce = /"nonce":"([^"]+)"/.exec(source.html)![1]
  const data = { type: 'quirky-panel-action', requestId: 'one', action: 'commands.invoke' }
  const message = { nonce, kind: 'action', data: { ...data, params: { id: 'panel.read' } } }
  await act(async () => onMessage({ nativeEvent: { data: JSON.stringify(message) } }))
}

it('keeps the open panel through a lost connection and gives it a working session after', async () => {
  const tree = await openPanel()
  expect(phone.documents).toBe(1)

  await host.setState('reconnecting')
  expect(documentsShown(tree)).toHaveLength(1)
  expect(said(tree)).toContain('may be out of date')

  await host.setState('connected')
  await pressIn(tree)
  expect(said(tree)).not.toContain('may be out of date')
  expect(phone.documents).toBe(1)
  expect(host.opened).toHaveLength(2)
  expect(host.opened[1]!.handle).not.toBe(host.opened[0]!.handle)
  expect(host.actions).toEqual([
    expect.objectContaining({ handle: host.opened[1]!.handle, sessionToken: TOKENS[1] })
  ])
  expect(phone.delivered).toEqual([expect.stringContaining('"requestId":"one","ok":true')])
})

it('loads the new document when the plugin changed while the phone was away', async () => {
  const tree = await openPanel()
  await host.setState('reconnecting')
  host.serve('<h1>Runs, updated</h1>')
  await host.setState('connected')

  expect(phone.documents).toBe(2)
  expect(documentsShown(tree)[0]!.props.source.html).toContain('Runs, updated')
})

it.each(['closed by the host', 'unpaired'])('removes the panel once it is %s', async (reason) => {
  const tree = await openPanel()
  if (reason === 'unpaired') {
    await host.setState('auth-failed')
  } else {
    await act(async () => host.opened[0]!.emit({ type: 'closed' }))
  }
  expect(documentsShown(tree)).toHaveLength(0)
  expect(said(tree)).toContain('The plugin panel closed or its host disconnected.')
})
