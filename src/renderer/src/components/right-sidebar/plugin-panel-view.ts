export type PanelView = { version: number; value: unknown }

export function parsePanelView(json: unknown): PanelView | null {
  const limit = 32 * 1024
  if (
    typeof json !== 'string' ||
    json.length > limit ||
    new TextEncoder().encode(json).length > limit
  ) {
    return null
  }
  try {
    const view: unknown = JSON.parse(json)
    if (
      typeof view === 'object' &&
      view &&
      'version' in view &&
      'value' in view &&
      typeof view.version === 'number' &&
      Number.isSafeInteger(view.version) &&
      view.version > 0
    ) {
      return { version: view.version, value: view.value }
    }
  } catch {
    return null
  }
  return null
}

export function capturePanelView(frame: Window): Promise<PanelView | null> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const until = performance.now() + 250
    const timeout = setTimeout(() => finish(null), 250)
    function finish(view: PanelView | null) {
      clearTimeout(timeout)
      port1.close()
      resolve(view)
    }
    port1.onmessage = (event) =>
      finish(performance.now() <= until ? parsePanelView(event.data) : null)
    port1.onmessageerror = () => finish(null)
    try {
      frame.postMessage({ type: 'quirky.view.capture' }, '*', [port2])
    } catch {
      port2.close()
      finish(null)
    }
  })
}
