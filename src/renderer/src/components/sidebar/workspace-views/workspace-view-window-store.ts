import { create } from 'zustand'
import { ALL_WORKSPACE_VIEW_ID } from '../../../../../shared/workspace-view/workspace-view-ui'
import type { WorkspaceViewDraft } from '../../../../../shared/workspace-view/effective-workspace-view'

/** Electron scopes sessionStorage to each window, so the key needs no window id. */
export const ACTIVE_WORKSPACE_VIEW_STORAGE_KEY = 'quirky.workspaceView.active'

function readStoredViewId(): string {
  try {
    return (
      globalThis.sessionStorage?.getItem(ACTIVE_WORKSPACE_VIEW_STORAGE_KEY) || ALL_WORKSPACE_VIEW_ID
    )
  } catch {
    return ALL_WORKSPACE_VIEW_ID
  }
}

function storeViewId(viewId: string): void {
  try {
    globalThis.sessionStorage?.setItem(ACTIVE_WORKSPACE_VIEW_STORAGE_KEY, viewId)
  } catch {
    // sessionStorage can be unavailable; the view then resets to All on reload.
  }
}

/**
 * What only this window knows about the sidebar views: which one shows and its unsaved edits.
 * Never persisted with the shared UI state, so another window or the phone keeps its own.
 */
type WorkspaceViewWindowState = {
  activeViewId: string
  drafts: Record<string, WorkspaceViewDraft | undefined>
  /** Whether archived workspaces show; Hide › Archived is on by default and resets with the window. */
  showArchived: boolean
  setActiveViewId: (viewId: string) => void
  setDraft: (viewId: string, draft: WorkspaceViewDraft | undefined) => void
  setShowArchived: (show: boolean) => void
}

export const useWorkspaceViewWindowStore = create<WorkspaceViewWindowState>((set) => ({
  activeViewId: readStoredViewId(),
  drafts: {},
  showArchived: false,
  setActiveViewId: (viewId) => {
    storeViewId(viewId)
    set({ activeViewId: viewId })
  },
  setDraft: (viewId, draft) =>
    set((state) => {
      const drafts = { ...state.drafts }
      if (draft) {
        drafts[viewId] = draft
      } else {
        delete drafts[viewId]
      }
      return { drafts }
    }),
  setShowArchived: (showArchived) => set({ showArchived })
}))
