import { ipcRenderer } from 'electron'

let bound = false
export function listenForPanelChecks() {
  if (bound) {
    return
  }
  bound = true
  ipcRenderer.on(
    'plugins:checkPanel',
    (event, { id, name, html }: { id: string; name: string; html: string }) => {
      const port = event.ports[0]
      if (!port) {
        return
      }
      if (
        !Array.from(document.getElementsByTagName('iframe')).some((frame) => frame.name === name)
      ) {
        port.postMessage(true)
        port.close()
        return
      }
      const probe = document.createElement('iframe')
      probe.hidden = true
      probe.inert = true
      probe.setAttribute('sandbox', 'allow-scripts')
      probe.srcdoc = html
      const timer = setTimeout(() => finish(false), 4900)
      function finish(ready: boolean) {
        clearTimeout(timer)
        window.removeEventListener('message', receive)
        probe.remove()
        port.postMessage(ready)
        port.close()
      }
      function receive(message: MessageEvent) {
        if (message.source === probe.contentWindow && message.data?.probe === id) {
          finish(message.data.ready === true)
        }
      }
      window.addEventListener('message', receive)
      document.body.append(probe)
    }
  )
}
