import { randomUUID } from 'node:crypto'
import { expect, type ElectronApplication } from '@stablyai/playwright-test'
import { z } from 'zod'
import {
  buildMobilePluginPanelDocument,
  MOBILE_PLUGIN_PANEL_DELIVER
} from '../../../mobile/src/mobile-web-shell/mobile-plugin-panel-document'
import { MOBILE_NATIVE_CHAT_VISUAL_THEME } from '../../../mobile/src/session/mobile-native-chat-visual-theme'
import {
  SYSTEM_EXPLORER,
  type SystemExplorerPlace
} from '../../../src/shared/behavior-review/system-explorer'
import { mobilePluginPanelChunkSchema } from '../../../src/shared/plugins/mobile-plugin-panel-wire'
import {
  mobilePluginActions,
  PANEL_ACTION_RESULT_TYPE,
  panelRequestEnvelope
} from '../../../src/shared/plugins/plugin-panel-session-wire'
import {
  PANEL_DESIGN_TOKEN_ALLOWLIST,
  PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER,
  PANEL_SHELL_TOKENS_PLACEHOLDER
} from '../../../src/shared/plugins/plugin-panel-shell'
import type { PairedMobileSocket } from './paired-mobile-client'

/** Calls over one phone socket; the host closes a panel when the socket that opened it ends. */
export function panelRequests(socket: PairedMobileSocket) {
  return async (method: string, params: unknown) => {
    const id = randomUUID()
    socket.send(id, method, params)
    const frame = () => socket.frames.find((f) => f.id === id)
    await expect
      .poll(frame, { timeout: 15000, intervals: [10, 30, 100] })
      .toMatchObject({ ok: true })
    return frame()?.result
  }
}

const actionMessage = z.object({
  nonce: z.string(),
  kind: z.literal('action'),
  data: panelRequestEnvelope.extend({ action: z.enum(mobilePluginActions) })
})
const reply = z.object({
  outcome: z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), value: z.unknown() }),
    z.object({ ok: z.literal(false), error: z.string(), code: z.string() })
  ])
})

// Substitute the WebView's native message transport only. Keep the phone's
// sandbox document, plugin HTML, session and encrypted calls to the owner.
export async function openMobilePanelView(
  app: ElectronApplication,
  request: (method: string, params: unknown) => Promise<unknown>,
  handle: string,
  ready: { length: number; sessionToken: string },
  title: string,
  place?: SystemExplorerPlace
) {
  let html = ''
  while (html.length < ready.length) {
    const chunk = mobilePluginPanelChunkSchema.parse(
      await request('plugins.mobile.panelRead', { handle, offset: html.length })
    )
    if (chunk.offset !== html.length || html.length + chunk.text.length > ready.length) {
      throw new Error('Unexpected mobile panel chunk')
    }
    html += chunk.text
  }
  const nonce = randomUUID()
  const { colorScheme, tokens } = MOBILE_NATIVE_CHAT_VISUAL_THEME
  const documentHtml = buildMobilePluginPanelDocument(
    html
      .replace(PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER, colorScheme)
      .replace(
        PANEL_SHELL_TOKENS_PLACEHOLDER,
        PANEL_DESIGN_TOKEN_ALLOWLIST.map((key) => `${key}:${tokens[key]};`).join('')
      ),
    nonce,
    title,
    place && { ...place, slotId: SYSTEM_EXPLORER.slotId }
  )
  const [page] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(async ({ BrowserWindow }, partition) => {
      const win = new BrowserWindow({
        width: 390,
        height: 844,
        useContentSize: true,
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition }
      })
      await win.loadURL('about:blank')
    }, `mobile-panel-${randomUUID()}`)
  ])
  try {
    await page.exposeBinding('postMobileMessage', async ({ frame }, raw: string) => {
      if (frame !== page.mainFrame()) {
        return
      }
      const message = actionMessage.parse(JSON.parse(raw))
      if (message.nonce !== nonce) {
        return
      }
      const { action, requestId, params } = message.data
      const { outcome } = reply.parse(
        await request('plugins.mobile.panelAction', {
          handle,
          sessionToken: ready.sessionToken,
          action,
          params
        })
      )
      await page.evaluate(
        ({ key, response }) => {
          const deliver = Reflect.get(window, key)
          deliver(response)
        },
        {
          key: MOBILE_PLUGIN_PANEL_DELIVER,
          response: {
            type: PANEL_ACTION_RESULT_TYPE,
            requestId,
            ...outcome,
            ...(!outcome.ok ? { errorCode: outcome.code } : {})
          }
        }
      )
    })
    await page.evaluate(() => {
      Object.defineProperty(window, 'ReactNativeWebView', {
        value: { postMessage: Reflect.get(window, 'postMobileMessage') }
      })
    })
    await page.setContent(documentHtml)
    return page
  } catch (error) {
    await page.close()
    throw error
  }
}
