import type { Session, WebContents } from 'electron'

const guests = new WeakMap<WebContents, { session: Session; page: boolean; frame: boolean }>()
const counts = new WeakMap<Session, number>()
const extensionRules = new WeakSet<object>()
const extensionObservers = new WeakSet<object>()
const listeners = new WeakMap<object, Set<() => void>>()

function changeCount(session: Session, before: number, after: number): void {
  if (after === 0) {
    counts.delete(session)
  } else {
    counts.set(session, after)
  }
  if (before === 0 || after === 0) {
    listeners.get(session)?.forEach((refresh) => refresh())
  }
}

export function setBrowserGuestUserAgentDemand(
  guest: WebContents,
  source: 'page' | 'frame',
  needed: boolean
): void {
  const current = guests.get(guest)
  if (current) {
    current[source] = needed
    if (!current.page && !current.frame) {
      clearBrowserGuestUserAgentDemand(guest)
    }
  } else if (needed) {
    const session = guest.session
    guests.set(guest, { session, page: source === 'page', frame: source === 'frame' })
    const count = counts.get(session) ?? 0
    changeCount(session, count, count + 1)
  }
}

export function clearBrowserGuestUserAgentDemand(guest: WebContents): void {
  const current = guests.get(guest)
  if (!current) {
    return
  }
  guests.delete(guest)
  const count = counts.get(current.session) ?? 1
  changeCount(current.session, count, count - 1)
}

export function hasBrowserSessionUserAgentDemand(session: Session): boolean {
  return counts.has(session)
}

export function setBrowserExtensionHeaderDemand(
  session: object,
  source: 'rules' | 'observer',
  needed: boolean
): void {
  const demand = source === 'rules' ? extensionRules : extensionObservers
  if (demand.has(session) === needed) {
    return
  }
  if (needed) {
    demand.add(session)
  } else {
    demand.delete(session)
  }
  listeners.get(session)?.forEach((refresh) => refresh())
}

export function hasBrowserExtensionHeaderDemand(session: Session): boolean {
  return extensionRules.has(session) || extensionObservers.has(session)
}

export function hasBrowserExtensionRequestObserver(session: Session): boolean {
  return extensionObservers.has(session)
}

export function watchBrowserSessionHeaderDemand(session: Session, refresh: () => void): () => void {
  let set = listeners.get(session)
  if (!set) {
    set = new Set()
    listeners.set(session, set)
  }
  set.add(refresh)
  return () => {
    set.delete(refresh)
    if (set.size === 0 && listeners.get(session) === set) {
      listeners.delete(session)
    }
  }
}
