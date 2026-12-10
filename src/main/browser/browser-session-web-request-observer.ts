export type ObservedWebRequestEvent = 'onBeforeRequest' | 'onBeforeSendHeaders'

export type ObservedWebRequestDetails = {
  id?: number
  url: string
  resourceType?: string
  webContentsId?: number
}

type Observer = (
  session: Electron.Session,
  event: ObservedWebRequestEvent,
  details: ObservedWebRequestDetails
) => void

const guestObservers = new Map<number, Set<Observer>>()

export function observeBrowserGuestRequests(webContentsId: number, next: Observer): () => void {
  let observers = guestObservers.get(webContentsId)
  if (!observers) {
    observers = new Set()
    guestObservers.set(webContentsId, observers)
  }
  observers.add(next)
  return () => {
    const current = guestObservers.get(webContentsId)
    current?.delete(next)
    if (current?.size === 0) {
      guestObservers.delete(webContentsId)
    }
  }
}

export function reportBrowserSessionWebRequest(
  session: Electron.Session,
  event: ObservedWebRequestEvent,
  details: ObservedWebRequestDetails
): void {
  if (details.webContentsId === undefined) {
    return
  }
  const observers = guestObservers.get(details.webContentsId)
  if (!observers) {
    return
  }
  for (const guestObserver of observers) {
    try {
      guestObserver(session, event, details)
    } catch (error) {
      console.warn('[browser] guest web request observer failed:', error)
    }
  }
}
