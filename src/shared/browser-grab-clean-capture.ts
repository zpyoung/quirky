// Leave time for the remote host's negative acknowledgement to reach Draw.
export const BROWSER_GRAB_CLEAN_HOST_BUDGET_MS = 4_000
export const BROWSER_GRAB_CLEAN_VIEWER_BUDGET_MS = 5_000

export type BrowserCleanPageCapture = { dataUrl: string; width: number; height: number }

export type BrowserCaptureCleanPageArgs = { browserPageId: string; requestId: string }
