type TabIdentities = { byPage: Map<string, number>; byId: Map<number, string> }
const identitiesBySession = new WeakMap<object, TabIdentities>()
let nextReservedId = 2 ** 31

/** Initially Chrome's familiar numeric ID; never change it when this page remounts a guest. */
export function extensionTabIdForPage(
  session: object,
  pageId: string,
  firstGuestId: number
): number {
  let identities = identitiesBySession.get(session)
  if (!identities) {
    identities = { byPage: new Map(), byId: new Map() }
    identitiesBySession.set(session, identities)
  }
  const previous = identities.byPage.get(pageId)
  if (previous !== undefined) {
    return previous
  }
  const id = identities.byId.has(firstGuestId) ? nextReservedId++ : firstGuestId
  identities.byPage.set(pageId, id)
  identities.byId.set(id, pageId)
  return id
}

export function extensionPageIdForTabId(session: object, tabId: number): string | undefined {
  return identitiesBySession.get(session)?.byId.get(tabId)
}

export function forgetExtensionTabPage(session: object, pageId: string): void {
  const identities = identitiesBySession.get(session)
  const id = identities?.byPage.get(pageId)
  if (identities && id !== undefined) {
    identities.byPage.delete(pageId)
    identities.byId.delete(id)
  }
}
