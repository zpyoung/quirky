import { terminalHasStoredInlineImages } from '@/lib/pane-manager/pane-inline-images'
import { useAppStore } from '@/store'
import { resolveTerminalInlineImagesEnabled } from '../../../../../shared/terminal-inline-images-settings'
import type { PtyTransport } from '../pty-transport-types'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { shouldWritePtyOutputForeground } from './foreground-output-scan'

const MAX_HIDDEN_GRAPHICS_RETAINERS = 2
const hiddenRetainers = new Set<PtyTransport>()
const deliveryByTransport = new WeakMap<
  PtyTransport,
  { ptyId: string; hidden: boolean; retain: boolean; gap?: true }
>()

export function retainsHiddenGraphics(transport: PtyTransport, ptyId: string | null): boolean {
  const delivery = deliveryByTransport.get(transport)
  return delivery?.ptyId === ptyId && delivery.retain
}

export function hasHiddenGraphicsOutputGap(transport: PtyTransport, ptyId: string | null): boolean {
  const delivery = deliveryByTransport.get(transport)
  return delivery?.ptyId === ptyId && delivery.gap === true
}

export function bindHiddenGraphicsDelivery(session: ConnectPanePtySession): {
  sync: (
    ptyId: string | null,
    hidden: boolean,
    transportGate: boolean,
    mainGate: boolean
  ) => boolean
  release: () => void
} {
  const transport = session.transport
  let unsubscribe: (() => void) | undefined
  const stopRetaining = (): void => {
    hiddenRetainers.delete(transport)
    unsubscribe?.()
    unsubscribe = undefined
  }
  const release = (): void => {
    stopRetaining()
    deliveryByTransport.delete(transport)
  }

  session.revokeHiddenGraphicsAfterGap = (ptyId: string): void => {
    const delivery = deliveryByTransport.get(transport)
    if (
      delivery?.ptyId !== ptyId ||
      !delivery.hidden ||
      !delivery.retain ||
      shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
    ) {
      return
    }
    delivery.gap = true
    delivery.retain = false
    stopRetaining()
    session.skippedQueryCarry = null
    session.syncHiddenRendererPtyDelivery(ptyId === session.legacyRelayBridgePtyId)
  }

  return {
    sync(ptyId, hidden, transportGate, mainGate) {
      if (ptyId === null || session.disposed || (!transportGate && !mainGate)) {
        release()
        return false
      }
      const settings = hidden ? useAppStore.getState().settings : undefined
      const canRetain =
        resolveTerminalInlineImagesEnabled(settings?.terminalInlineImages) &&
        (transportGate ||
          (mainGate &&
            settings?.terminalMainSideEffectAuthority !== false &&
            settings?.terminalHiddenDeliveryGate !== false))
      const previous = deliveryByTransport.get(transport)
      const samePty = previous?.ptyId === ptyId
      if (samePty && previous.hidden === hidden) {
        // a denied pane may already have lost bytes; reconsider only after reveal
        if (previous.retain && !canRetain) {
          previous.retain = false
          stopRetaining()
        }
        return hidden && previous.retain
      }
      stopRetaining()
      const restoring =
        session.hiddenOutputRestorePtyId === ptyId &&
        (session.hiddenOutputRestoreNeeded || session.hiddenOutputRestoreInFlight !== null)
      const retain =
        canRetain &&
        (hidden
          ? !restoring &&
            (!previous || samePty) &&
            hiddenRetainers.size < MAX_HIDDEN_GRAPHICS_RETAINERS &&
            terminalHasStoredInlineImages(session.pane.terminal)
          : samePty && previous.retain)
      const gap = samePty && (!hidden || restoring) ? previous.gap : undefined
      deliveryByTransport.set(transport, { ptyId, hidden, retain, gap })
      const retaining = hidden && retain
      if (retaining) {
        hiddenRetainers.add(transport)
        unsubscribe = useAppStore.subscribe((current, previousState) => {
          if (
            current.settings?.terminalInlineImages !==
              previousState.settings?.terminalInlineImages ||
            current.settings?.terminalHiddenDeliveryGate !==
              previousState.settings?.terminalHiddenDeliveryGate ||
            current.settings?.terminalMainSideEffectAuthority !==
              previousState.settings?.terminalMainSideEffectAuthority
          ) {
            session.syncHiddenRendererPtyDelivery()
          }
        })
      }
      return retaining
    },
    release
  }
}
