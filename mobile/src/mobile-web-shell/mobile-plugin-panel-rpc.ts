import { randomUUID } from 'expo-crypto'
import { z } from 'zod'
import {
  mobilePanelCatalogSchema,
  mobilePluginPanelChunkSchema,
  mobilePluginPanelFrameSchema
} from '../../../src/shared/plugins/mobile-plugin-panel-wire'
import type { PluginPanelPush } from '../../../src/shared/plugins/plugin-panel-push'
import type { RpcClient } from '../transport/rpc-client'
import { rpcResultOrThrow } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { RpcMethodName } from '../transport/rpc-params-contract'

const OPTIONS = { failWhenDisconnected: true }

function operation<Method extends RpcMethodName, Value>(method: Method, result: z.ZodType<Value>) {
  return rpcResultOrThrow({
    name: `mobile-plugin-panel:${method}`,
    method: method,
    read: rpcResultVariant('mobile-plugin-panel', result)
  })
}

const catalog = operation('plugins.mobile.catalog', mobilePanelCatalogSchema)
const close = operation('plugins.mobile.panelClose', z.object({ closed: z.literal(true) }))
const read = operation('plugins.mobile.panelRead', mobilePluginPanelChunkSchema)
const action = operation(
  'plugins.mobile.panelAction',
  z.object({
    outcome: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), value: z.unknown() }),
      z.object({
        ok: z.literal(false),
        error: z.string(),
        code: z.string(),
        retryAfterMs: z.number().optional()
      })
    ])
  })
)

export async function listMobilePluginPanels(client: RpcClient) {
  return catalog.interpret(await catalog.request(client, undefined, OPTIONS))
}

export async function callMobilePluginPanel(
  client: RpcClient,
  params: Parameters<typeof action.request>[1]
) {
  return action.interpret(await action.request(client, params, OPTIONS))
}

type PanelAddress = { pluginKey: string; panelId: string }
export type OpenMobilePluginPanel = {
  html: string
  sessionToken: string
  handle: string
  opensLinks: boolean
}
type PanelHandlers = {
  onReady: (value: OpenMobilePluginPanel) => void
  onPush: (event: PluginPanelPush) => void
  /** The host closed the panel, or this phone may no longer open it. */
  onClosed: () => void
}

/**
 * Opens a panel and opens it again after each disconnect. The host drops a panel's session with
 * its connection, so every connection needs its own handle and token.
 */
export function keepMobilePluginPanelOpen(
  client: RpcClient,
  panel: PanelAddress,
  handlers: PanelHandlers & { onLost: () => void }
): () => void {
  let stopSession: (() => void) | null = null
  let ended = false
  const stop = () => {
    ended = true
    stopState()
    stopSession?.()
    stopSession = null
  }
  const end = () => {
    if (!ended) {
      stop()
      handlers.onClosed()
    }
  }
  const follow = (state: ReturnType<RpcClient['getState']>) => {
    if (state === 'connected') {
      stopSession ??= subscribeMobilePluginPanel(
        client,
        { ...panel, handle: randomUUID() },
        { ...handlers, onClosed: end }
      )
    } else if (state === 'auth-failed') {
      end()
    } else {
      stopSession?.()
      stopSession = null
      handlers.onLost()
    }
  }
  const stopState = client.onStateChange(follow)
  follow(client.getState())
  return stop
}

function subscribeMobilePluginPanel(
  client: RpcClient,
  params: PanelAddress & { handle: string },
  handlers: PanelHandlers
): () => void {
  let opening = 0
  let ready = false
  let closed = false
  const fail = () => {
    if (!closed) {
      closed = true
      clearTimeout(timeout)
      handlers.onClosed()
    }
  }
  const timeout = setTimeout(fail, 20_000)
  const unsubscribe = client.subscribe('plugins.mobile.panelOpen', params, (raw) => {
    if (closed) {
      return
    }
    const parsed = mobilePluginPanelFrameSchema.safeParse(raw)
    if (!parsed.success) {
      fail()
      return
    }
    const frame = parsed.data
    switch (frame.type) {
      case 'ready': {
        // A replacement connection replays the request, and its host opens a new session.
        const current = ++opening
        void (async () => {
          const sections: string[] = []
          let offset = 0
          while (!closed && current === opening && offset < frame.length) {
            const chunk = read.interpret(
              await read.request(client, { handle: params.handle, offset }, OPTIONS)
            )
            if (chunk.offset !== offset || offset + chunk.text.length > frame.length) {
              throw new Error('Invalid plugin panel response.')
            }
            sections.push(chunk.text)
            offset += chunk.text.length
          }
          if (!closed && current === opening) {
            ready = true
            clearTimeout(timeout)
            handlers.onReady({
              html: sections.join(''),
              sessionToken: frame.sessionToken,
              handle: params.handle,
              opensLinks: frame.opensLinks === true
            })
          }
        })().catch(() => {
          // A lost connection fails the read first, and the panel opens again after it.
          if (current === opening && client.getState() === 'connected') {
            fail()
          }
        })
        break
      }
      case 'push':
        if (ready && frame.push.pluginKey === params.pluginKey) {
          handlers.onPush(frame.push)
        }
        break
      case 'closed':
        fail()
        break
    }
  })
  return () => {
    closed = true
    clearTimeout(timeout)
    unsubscribe()
    void close.request(client, { handle: params.handle }, OPTIONS).catch(() => undefined)
  }
}
