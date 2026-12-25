import { create } from 'zustand'
import type { MutableRefObject } from 'react'
import type { PanelView } from '@/components/right-sidebar/plugin-panel-view'

export type PluginPanelDraft = { viewScope: string; view: PanelView }

/** What a dialog asks of the panel frame it hosts. */
export type PluginPanelDialogFrame = {
  draft: PluginPanelDraft | undefined
  /** Resolves undefined while the panel has not loaded, so an earlier draft survives. */
  capture: MutableRefObject<(() => Promise<PluginPanelDraft | null | undefined>) | null>
  /** Set when the dialog reviews something the user picked, which the panel reads by this id. */
  captureId?: string
  onClose: () => void
}

type PluginPanelDialogRequest = {
  id: string
  pluginKey: string
  tabKey: string
  title: string
  returnFocus: Element | null
  captureId?: string
}

type PluginPanelDialogState = {
  request: PluginPanelDialogRequest | null
  focusRequests: number
  /** Kept for this app session only, keyed by panel tab key. */
  drafts: Map<string, PluginPanelDraft>
  /** Returns the new dialog's id, or null when the open dialog was refocused instead. */
  open: (
    request: Pick<PluginPanelDialogRequest, 'pluginKey' | 'tabKey' | 'title' | 'captureId'>
  ) => string | null
  close: (id: string) => void
}

let dialogCount = 0

export const usePluginPanelDialogStore = create<PluginPanelDialogState>()((set, get) => ({
  request: null,
  focusRequests: 0,
  drafts: new Map(),
  open: (request) => {
    if (get().request) {
      set((state) => ({ focusRequests: state.focusRequests + 1 }))
      return null
    }
    const id = `plugin-dialog:${++dialogCount}`
    set({ request: { ...request, id, returnFocus: globalThis.document?.activeElement ?? null } })
    return id
  },
  close: (id) => {
    const { request } = get()
    if (request?.id !== id) {
      return
    }
    set({ request: null })
    if (request.captureId) {
      // It only lives while its review is open. A saved one is not affected.
      void window.api.plugins.discardCapture?.(request.captureId).catch(() => {})
    }
  }
}))
