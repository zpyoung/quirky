const visibilityByGuest = new WeakMap<Electron.WebContents, boolean | null>()

/** What the guest's pane last reported: painted (true), hidden (false) or undecided (null). */
export function setBrowserGuestSemanticVisibility(
  guest: Electron.WebContents,
  visible: boolean | null
): void {
  visibilityByGuest.set(guest, visible)
}

export function readBrowserGuestSemanticVisibility(guest: Electron.WebContents): boolean | null {
  return visibilityByGuest.get(guest) ?? null
}
