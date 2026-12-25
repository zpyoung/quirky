import React, { useCallback, useEffect, useMemo, useRef } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { usePluginPanels } from '@/store/plugin-panels'
import { usePluginPanelDialogStore, type PluginPanelDialogFrame } from '@/store/plugin-panel-dialog'
import PluginPanel from '../right-sidebar/PluginPanel'

/** Modal host for a plugin command declaring `presentation: "dialog"`. */
export default function PluginPanelDialog(): React.JSX.Element | null {
  const request = usePluginPanelDialogStore((state) => state.request)
  const focusRequests = usePluginPanelDialogStore((state) => state.focusRequests)
  const panel = usePluginPanels().find((entry) => entry.tabKey === request?.tabKey)
  const contentRef = useRef<HTMLDivElement>(null)
  const capture: PluginPanelDialogFrame['capture'] = useRef(null)
  const closing = useRef(false)
  const id = request?.id
  const tabKey = request?.tabKey
  const captureId = request?.captureId
  const revoked = !panel

  const close = useCallback(async () => {
    if (!id || !tabKey || closing.current) {
      return
    }
    closing.current = true
    // What is typed in a review goes with the capture it was about.
    const draft = captureId ? null : await capture.current?.()
    const { drafts, close: dismiss } = usePluginPanelDialogStore.getState()
    // a slow or oversized capture yields nothing, so keep the last good draft
    if (draft) {
      drafts.set(tabKey, draft)
    }
    dismiss(id)
  }, [captureId, id, tabKey])

  const frame = useMemo<PluginPanelDialogFrame>(
    () => ({
      draft:
        tabKey && !captureId ? usePluginPanelDialogStore.getState().drafts.get(tabKey) : undefined,
      capture,
      captureId,
      onClose: () => void close()
    }),
    [captureId, close, tabKey]
  )

  useEffect(() => {
    if (id && tabKey && revoked) {
      usePluginPanelDialogStore.getState().drafts.delete(tabKey)
      usePluginPanelDialogStore.getState().close(id)
    }
  }, [id, revoked, tabKey])

  useEffect(() => {
    if (focusRequests) {
      contentRef.current?.querySelector('iframe')?.focus()
    }
  }, [focusRequests])

  if (!request || !panel) {
    return null
  }
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : void close())}>
      <DialogContent
        ref={contentRef}
        surface="panel"
        className="flex h-[min(36rem,calc(100vh-3rem))] flex-col overflow-hidden sm:max-w-xl"
        // The panel takes focus once it loads; the close button should not claim it first.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          contentRef.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          const target = request.returnFocus
          if (target instanceof HTMLElement && target.isConnected) {
            event.preventDefault()
            target.focus({ preventScroll: true })
          }
        }}
      >
        <div className="shrink-0 border-b border-border py-3 pr-12 pl-4">
          <DialogTitle size="compact">{request.title}</DialogTitle>
          <DialogDescription size="compact">{panel.pluginName}</DialogDescription>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          <PluginPanel tabKey={request.tabKey} tabId={request.id} dialog={frame} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
