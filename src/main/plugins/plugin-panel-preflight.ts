import { randomUUID } from 'node:crypto'
import { MessageChannelMain, type WebContents } from 'electron'
import { PLUGIN_PANEL_FRAME_NAME_PREFIX } from '../../shared/plugins/plugin-panel-bridge'
import { pluginPanelTabKey } from '../../shared/plugins/plugin-tab-key'

export function checkPanelDocument(
  sender: WebContents,
  pluginKey: string,
  panelId: string,
  html: string,
  signal: AbortSignal
) {
  return new Promise<void>((resolve, reject) => {
    const { port1, port2 } = new MessageChannelMain()
    const id = randomUUID()
    const abort = () => finish(false)
    const timer = setTimeout(abort, 5000)
    function finish(ready: boolean) {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      port1.close()
      if (ready) {
        resolve()
      } else {
        reject(new Error('panel_unavailable'))
      }
    }
    if (signal.aborted || sender.isDestroyed()) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    port1.once('message', (event) => finish(event.data === true))
    port1.start()
    const name = PLUGIN_PANEL_FRAME_NAME_PREFIX + pluginPanelTabKey(pluginKey, panelId)
    const document = html.replace(
      '<script>',
      `<script>
 (function(){
 let healthy=true
 window.addEventListener("error",()=>{healthy=false})
 window.addEventListener("load",()=>window.parent.postMessage({probe:"${id}",ready:healthy},"*"))
 })();
 `
    )
    try {
      sender.postMessage('plugins:checkPanel', { id, name, html: document }, [port2])
    } catch {
      abort()
    }
  })
}
