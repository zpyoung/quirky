import { useEffect } from 'react'
import { floatingTerminalCreateActions } from '@/lib/floating-workspace-tab-creation'
import { useContextualTour } from '@/components/contextual-tours/use-contextual-tour'
import { createFloatingTerminalPanelDragActions } from './floating-terminal-panel-drag-actions'
import type { FloatingTerminalPanelProps } from './floating-terminal-panel-types'
import { useFloatingTerminalFocusLifecycle } from './use-floating-terminal-focus-lifecycle'
import { useFloatingTerminalGlobalShortcutListeners } from './use-floating-terminal-global-shortcut-listeners'
import { useFloatingTerminalGuestBridge } from './use-floating-terminal-guest-bridge'
import { useFloatingTerminalInitialFocusEffects } from './use-floating-terminal-initial-focus-effects'
import { useFloatingTerminalOrchestrationDismissal } from './use-floating-terminal-orchestration-dismissal'
import { useFloatingTerminalOrchestrationVisibility } from './use-floating-terminal-orchestration-visibility'
import { useFloatingTerminalPanelFocusReclaim } from './use-floating-terminal-panel-focus-reclaim'
import { useFloatingTerminalPanelGeometry } from './use-floating-terminal-panel-geometry'
import { useFloatingWorkspaceChromeModel } from './use-floating-workspace-chrome-model'
import { useFloatingTerminalPanelLocalState } from './use-floating-terminal-panel-local-state'
import { useFloatingTerminalPanelMaximize } from './use-floating-terminal-panel-maximize'
import { useFloatingTerminalPanelShortcuts } from './use-floating-terminal-panel-shortcuts'
import { useFloatingTerminalPanelStoreState } from './use-floating-terminal-panel-store-state'
import { useFloatingTerminalShortcutDetails } from './use-floating-terminal-shortcut-details'

export function useFloatingTerminalPanelController({
  open,
  onOpenChange,
  tourInteractionSnapshot
}: FloatingTerminalPanelProps) {
  const storeState = useFloatingTerminalPanelStoreState()
  const shortcutDetails = useFloatingTerminalShortcutDetails()
  const localState = useFloatingTerminalPanelLocalState()

  useContextualTour('floating-workspace', open, 'floating_workspace_visible', {
    recordFeatureInteraction: tourInteractionSnapshot?.recordFeatureInteractionForTour ?? false,
    featureInteractionPersisted: tourInteractionSnapshot?.persisted,
    wasFeaturePreviouslyInteracted: tourInteractionSnapshot?.wasPreviouslyInteracted
  })

  const geometry = useFloatingTerminalPanelGeometry({ ...storeState, ...localState })
  const items = useFloatingWorkspaceChromeModel(localState.bounds.width, localState.bounds.height)
  useFloatingTerminalInitialFocusEffects({ ...items, ...localState, open })
  const orchestrationVisibility = useFloatingTerminalOrchestrationVisibility({
    ...localState,
    open
  })
  const focusReclaim = useFloatingTerminalPanelFocusReclaim({
    ...storeState,
    ...localState,
    ...items
  })
  const maximize = useFloatingTerminalPanelMaximize({ ...storeState, ...localState, open })
  const shortcuts = useFloatingTerminalPanelShortcuts({
    ...localState,
    ...items,
    ...maximize,
    open,
    onOpenChange
  })
  useFloatingTerminalGlobalShortcutListeners({ ...localState, ...shortcuts, open })
  useFloatingTerminalGuestBridge(open, items.paneProjection)
  useFloatingTerminalFocusLifecycle({ ...localState, ...items, open })
  const dragActions = createFloatingTerminalPanelDragActions({
    ...localState,
    ...geometry,
    ...focusReclaim,
    ...maximize
  })
  const orchestrationDismissal = useFloatingTerminalOrchestrationDismissal(localState)
  const { dragRef } = localState
  const { commitUserBounds } = geometry
  useEffect(() => {
    const drag = dragRef.current
    if (!open && drag) {
      dragRef.current = null
      if (drag.moved) {
        commitUserBounds()
      }
    }
  }, [commitUserBounds, dragRef, open])

  return {
    open,
    onOpenChange,
    ...storeState,
    ...shortcutDetails,
    ...localState,
    ...items,
    ...geometry,
    ...orchestrationVisibility,
    ...floatingTerminalCreateActions,
    ...focusReclaim,
    ...maximize,
    ...shortcuts,
    ...dragActions,
    ...orchestrationDismissal
  }
}
