import React from 'react'
import { SaveViewDialog } from './SaveViewDialog'
import { useSaveViewDialogStore } from './use-save-view-dialog'
import { saveWindowViewAsNew } from './workspace-view-actions'
import { useWindowWorkspaceView } from './workspace-view-state'

/** The window's one Save view dialog; the sidebar and the workspace board both open it. */
export function WindowSaveViewDialog(): React.JSX.Element {
  const open = useSaveViewDialogStore((s) => s.open)
  const setOpen = useSaveViewDialogStore((s) => s.setOpen)
  const view = useWindowWorkspaceView()
  return (
    <SaveViewDialog
      open={open}
      onOpenChange={setOpen}
      onSave={(name, starred) => saveWindowViewAsNew(view, name, starred)}
    />
  )
}
