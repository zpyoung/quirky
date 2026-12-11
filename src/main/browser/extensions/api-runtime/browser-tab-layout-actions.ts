import type { Session, WebContents } from 'electron'
import { withTimeout } from '../../../../shared/promise-timeout-fallback'
import { browserManager } from '../../browser-manager'
import { readBrowserGuestDiscardBlock } from '../../browser-guest-discard-protection'
import { readBrowserGuestSemanticVisibility } from '../../browser-guest-visibility-state'
import {
  extensionTabLayoutRow,
  extensionTabStripPageIds,
  rememberDiscardedExtensionTab,
  requestExtensionTabMutation
} from './browser-extension-tab-layout'
import type { ExtensionTab } from './tabs-api'
import { TabOperationError, type BrowserTabLifecycle } from './tab-operations'

type PageForGuest = (guest: WebContents, session: Session) => string | null

export function browserTabLayoutActions(
  session: Session,
  pageForGuest: PageForGuest
): Pick<BrowserTabLifecycle, 'move' | 'discard'> {
  return {
    async move(guests, destination, authorized) {
      const host = guests[0]?.hostWebContents
      if (!host) {
        throw new TabOperationError('Browser tab layout is unavailable')
      }
      const sources: { pageId: string; guestId: number }[] = []
      for (const guest of guests) {
        const pageId = pageForGuest(guest, session)
        if (!pageId || guest.hostWebContents !== host) {
          throw new TabOperationError('Browser tabs must belong to one window and profile')
        }
        sources.push({ pageId, guestId: guest.id })
      }
      const first = extensionTabLayoutRow(host, sources[0].pageId)
      if (!first) {
        throw new TabOperationError('Browser tab layout is unavailable')
      }
      const inSameStrip = (pageId: string): boolean => {
        const row = extensionTabLayoutRow(host, pageId)
        return (
          !!row?.movable && row.groupId === first.groupId && row.worktreeId === first.worktreeId
        )
      }
      const beforePageId = destination.before ? destination.nearPageId : null
      const expectedPages = extensionTabStripPageIds(host, first)
      const applied = await requestExtensionTabMutation(
        host,
        { kind: 'move', sources, beforePageId, expectedPages },
        () =>
          authorized() &&
          inSameStrip(destination.nearPageId) &&
          sources.every(
            ({ pageId }, index) =>
              inSameStrip(pageId) && pageForGuest(guests[index], session) === pageId
          )
      )
      if (!applied) {
        throw new TabOperationError('Browser tabs cannot move outside their current tab strip')
      }
    },
    async discard(tab, authorized) {
      const { guest } = tab
      if (!guest) {
        return false
      }
      const pageId = pageForGuest(guest, session)
      const host = pageId && guest.hostWebContents
      if (!pageId || !host || !extensionTabLayoutRow(host, pageId)) {
        return false
      }
      const canDiscard = (): boolean =>
        authorized() &&
        pageForGuest(guest, session) === pageId &&
        !guest.isFocused() &&
        readBrowserGuestSemanticVisibility(guest) === false &&
        !browserManager.isAgentLedGuest(guest.id) &&
        !browserManager.hasPendingPageDownloads(pageId, guest.id) &&
        !browserManager.getPopupPages().some((popup) => popup.openerBrowserPageId === pageId) &&
        readBrowserGuestDiscardBlock(guest, {
          devToolsActive: browserManager.isGuestDevToolsActive(guest)
        }) === null
      if (!canDiscard()) {
        return false
      }
      const url = guest.getURL()
      const title = guest.getTitle()
      const destroyed = Promise.withResolvers<boolean>()
      const markDestroyed = (): void => destroyed.resolve(true)
      guest.once('destroyed', markDestroyed)
      try {
        const applied = await requestExtensionTabMutation(
          host,
          { kind: 'discard', target: { pageId, guestId: guest.id } },
          canDiscard
        )
        if (
          !applied ||
          !(await withTimeout(destroyed.promise, 2_000, false)) ||
          browserManager.getGuestWebContentsId(pageId) !== null
        ) {
          return false
        }
        const saved: ExtensionTab = {
          ...tab,
          guest: undefined,
          audible: false,
          active: false,
          status: 'unloaded',
          discarded: true,
          contents: { getURL: () => url, getTitle: () => title }
        }
        rememberDiscardedExtensionTab(host, pageId, session, saved)
        return true
      } finally {
        if (!guest.isDestroyed()) {
          guest.removeListener('destroyed', markDestroyed)
        }
      }
    }
  }
}
