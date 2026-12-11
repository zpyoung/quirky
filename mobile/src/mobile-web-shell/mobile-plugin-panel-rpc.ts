import { z } from 'zod'
import {
  mobilePanelCatalogSchema,
  mobilePluginPanelChunkSchema,
  mobilePluginPanelFrameSchema
} from '../../../src/shared/plugins/mobile-plugin-panel-wire'
import type { PluginPanelPush } from '../../../src/shared/plugins/plugin-panel-push'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { RpcMethodName } from '../transport/rpc-params-contract'

const OPTIONS = { failWhenDisconnected: true }

function operation<Method extends RpcMethodName, Value>(method: Method, result: z.ZodType<Value>) {
  return bindDeferredRpcOperation(
    defineRpcOperation({
      name: `mobile-plugin-panel:${method}`,
      method,
      acceptance: 'require-result-or-throw',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant('mobile-plugin-panel', result)
    })
  )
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

export function subscribeMobilePluginPanel(
  client: RpcClient,
  params: {
    pluginKey: string
    panelId: string
    handle: string
  },
  handlers: {
    onReady: (value: { html: string; sessionToken: string }) => void
    onPush: (event: PluginPanelPush) => void
    onClosed: () => void
  }
): () => void {
  let reading = false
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
        if (reading) {
          fail()
          return
        }
        reading = true
        void (async () => {
          const sections: string[] = []
          let offset = 0
          while (!closed && offset < frame.length) {
            const chunk = read.interpret(
              await read.request(client, { handle: params.handle, offset }, OPTIONS)
            )
            if (chunk.offset !== offset || offset + chunk.text.length > frame.length) {
              throw new Error('Invalid plugin panel response.')
            }
            sections.push(chunk.text)
            offset += chunk.text.length
          }
          if (!closed) {
            ready = true
            clearTimeout(timeout)
            handlers.onReady({ html: sections.join(''), sessionToken: frame.sessionToken })
          }
        })().catch(fail)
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
  const stopState = client.onStateChange((state) => {
    if (state !== 'connected') {
      fail()
    }
  })
  return () => {
    closed = true
    clearTimeout(timeout)
    stopState()
    unsubscribe()
    void close.request(client, { handle: params.handle }, OPTIONS).catch(() => undefined)
  }
}
