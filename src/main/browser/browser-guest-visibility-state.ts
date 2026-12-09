const visibilityByGuest = new WeakMap<Electron.WebContents, boolean | null>()
const semanticVisibilityListeners = new Set<(guest: Electron.WebContents) => void>()

/** What the guest's pane last reported: painted (true), hidden (false) or undecided (null). */
export function setBrowserGuestSemanticVisibility(
  guest: Electron.WebContents,
  visible: boolean | null
): void {
  visibilityByGuest.set(guest, visible)
  for (const listener of semanticVisibilityListeners) {
    listener(guest)
  }
}

export function onBrowserGuestSemanticVisibilityChanged(
  listener: (guest: Electron.WebContents) => void
): () => void {
  semanticVisibilityListeners.add(listener)
  return () => semanticVisibilityListeners.delete(listener)
}

export function readBrowserGuestSemanticVisibility(guest: Electron.WebContents): boolean | null {
  return visibilityByGuest.get(guest) ?? null
}
