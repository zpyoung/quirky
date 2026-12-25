import type { BrowserTabSplitDirection } from './browser-tab-split-direction'

// Payload of main's `browser:requestTabCreate` IPC to the renderer that owns the window.
export type BrowserTabCreateRequest = {
  requestId: string
  url: string
  worktreeId?: string
  browserPageId?: string
  sessionProfileId?: string | null
  sessionPartition?: string
  activate?: boolean
  split?: BrowserTabSplitDirection
  splitFromTabId?: string
  /** Looks for the page first. Without `create`, that is all it does. */
  reuse?: { create: boolean }
}

/** `elsewhere`: the tab with the requested page ID shows another address now. */
export type BrowserTabFound = 'opened' | 'reused' | 'elsewhere' | 'none'

export type BrowserTabCreateReply = {
  requestId: string
  browserPageId?: string
  error?: string
  /** Only for a request with `reuse`. */
  found?: BrowserTabFound
}
