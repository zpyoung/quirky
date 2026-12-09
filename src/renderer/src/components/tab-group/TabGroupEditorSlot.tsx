import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry as lazy } from '@/lib/lazy-with-retry'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { hasPendingEditorBufferChange } from '../editor/editor-pending-flush'
import { EditorRevealFlash } from './EditorRevealFlash'

const EditorPanel = lazy(() => import('../editor/EditorPanel'))

// Keep recently visited worktree editors warm for 60s so rapid A<->B switching is 0ms with
// full Monaco find bar, TipTap undo stack, CSV filter/sort, and PDF/image viewport intact.
const HIDDEN_EDITOR_PARK_DELAY_MS = 60_000

function canSafelyParkHiddenEditor(fileId: string): boolean {
  const state = useAppStore.getState()
  // Never unmount an unflushed or dirty editor without user save.
  if (hasPendingEditorBufferChange(state, fileId)) {
    return false
  }
  const openFile = state.openFiles.find((file) => file.id === fileId)
  return !openFile?.isDirty
}

type TabGroupEditorSlotProps = {
  activeFileId: string
  activeViewStateId: string
  isVisible: boolean
  isFocused: boolean
  markdownAnnotationsEnabled: boolean
  attachEditorFileDropOwner: (node: HTMLDivElement | null) => void
}

export function TabGroupEditorSlot({
  activeFileId,
  activeViewStateId,
  isVisible,
  isFocused,
  markdownAnnotationsEnabled,
  attachEditorFileDropOwner
}: TabGroupEditorSlotProps): React.JSX.Element | null {
  const [parked, setParked] = useState(!isVisible)

  if (isVisible && parked) {
    setParked(false)
  }

  useEffect(() => {
    if (isVisible || parked) {
      return
    }
    const timer = window.setTimeout(() => {
      if (canSafelyParkHiddenEditor(activeFileId)) {
        setParked(true)
      }
    }, HIDDEN_EDITOR_PARK_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [activeFileId, isVisible, parked])

  if (!isVisible && parked) {
    return null
  }

  // Why: capture the drop before Monaco so the file opens as a tab here.
  return (
    <div
      ref={attachEditorFileDropOwner}
      className={isVisible ? 'absolute inset-0 flex min-h-0 min-w-0' : 'hidden'}
    >
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            {translate('auto.components.tab.group.TabGroupPanel.814fb04c43', 'Loading editor...')}
          </div>
        }
      >
        <EditorPanel
          activeFileId={activeFileId}
          activeViewStateId={activeViewStateId}
          isVisible={isVisible}
          isCmdSaveOwner={isFocused}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
        />
      </Suspense>
      <EditorRevealFlash viewStateId={activeViewStateId} />
    </div>
  )
}
