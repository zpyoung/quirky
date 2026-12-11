export const BROWSER_GUEST_EDIT_REPORT_CHANNEL = 'browser:guestEditReport'
export const BROWSER_CLIENT_GUEST_READY_CHANNEL = 'browser:clientGuestReady'

export type BrowserClientGuestWakeRequest = {
  environmentId: string
  browserPageId: string
  pageHostGeneration: number
}

export type BrowserGuestVisibilityReport = {
  browserPageId: string
  webContentsId: number
  generation: number
  /** Null until the pane has decided; a null page is never freed. */
  visible: boolean | null
}

export type BrowserGuestIdleDiscardToken = {
  rendererId: number
  generation: number
  /** Numbers the requests of one visibility episode so a late reply cannot settle a newer one. */
  attempt: number
}

export type BrowserGuestIdleDiscardRequest = BrowserGuestVisibilityReport & {
  policyToken: BrowserGuestIdleDiscardToken
}
