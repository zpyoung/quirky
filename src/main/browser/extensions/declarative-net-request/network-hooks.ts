import { webFrameMain, type Session, type WebContents } from 'electron'
import { setBrowserExtensionHeaderDemand } from '../../browser-session-ua-demand'
import type { ExtensionNetworkSession } from './network-session'
import { extensionTabIdForGuest, isExtensionTabLive } from '../api-runtime/browser-tabs'

export const extensionNetworkSessions = new WeakMap<Session, ExtensionNetworkSession>()
const guestSessions = new WeakMap<Session, Set<number>>()

export async function openExtensionNetworkSession(
  session: Session,
  admitted: () => boolean
): Promise<ExtensionNetworkSession | undefined> {
  const { ExtensionNetworkSession } = await import('./network-session')
  if (!admitted()) {
    return undefined
  }
  const instance = new ExtensionNetworkSession(
    session,
    admitted,
    (id) => guestSessions.get(session)?.has(id) === true,
    () => {
      if (extensionNetworkSessions.get(session) === instance) {
        extensionNetworkSessions.delete(session)
        setBrowserExtensionHeaderDemand(session, 'rules', false)
      }
    },
    session.getStoragePath(),
    {
      resolve: (id) => extensionTabIdForGuest(session, id),
      isLive: (id) => isExtensionTabLive(session, id)
    }
  )
  extensionNetworkSessions.set(session, instance)
  setBrowserExtensionHeaderDemand(session, 'rules', true)
  return instance
}

export async function forgetExtensionNetworkRules(
  session: object,
  id: string,
  storage: string | null
): Promise<void> {
  const { forgetEphemeralRules } = await import('./network-session')
  forgetEphemeralRules(session, id)
  if (storage) {
    const { removeExtensionRulesState } = await import('./rules-state-file')
    await removeExtensionRulesState(storage, id)
  }
}

export function trackExtensionNetworkGuest(guest: WebContents): void {
  const { session, id } = guest
  let guests = guestSessions.get(session)
  if (!guests) {
    guests = new Set()
    guestSessions.set(session, guests)
  }
  if (guests.has(id)) {
    return
  }
  guests.add(id)
  guest.on('did-frame-navigate', (_event, url, _code, _status, _main, processId, routingId) => {
    const runtime = extensionNetworkSessions.get(session)
    if (runtime) {
      const frame = webFrameMain.fromId(processId, routingId)
      if (frame && !frame.isDestroyed()) {
        runtime.frames.commit(runtime.engine, id, frame, url)
      }
    }
  })
  guest.once('destroyed', () => {
    guestSessions.get(session)?.delete(id)
    extensionNetworkSessions.get(session)?.frames.forgetContents(id)
  })
}
