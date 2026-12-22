import { createRendererHangWatch } from '../chat-plugin/chat-release-recovery'
import { isRecord } from '../../shared/agent-status-child-work-value-guards'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { PluginViewOff } from '../../shared/plugins/plugin-approval'
import type { PluginChatViewMount } from '../../shared/plugins/plugin-chat-view'

export const PLUGIN_VIEW_HANG_MS = 10_000

const mounted = new Map<number, readonly PluginChatViewMount[]>()

/** Replaces the plugin views one window says it has mounted. */
export function setMountedPluginViews(
  webContentsId: number,
  views: readonly PluginChatViewMount[]
): void {
  if (views.length > 0) {
    mounted.set(webContentsId, views)
  } else {
    mounted.delete(webContentsId)
  }
}

type ViewOffStore = {
  getSettings(): Pick<GlobalSettings, 'pluginViewsOff'>
  updateSettings(
    updates: Pick<GlobalSettings, 'pluginViewsOff'>,
    options: { notifyListeners: boolean }
  ): unknown
  flushOrThrow(): void
}

/** Turns the views off and puts that on disk before returning. */
export function turnOffPluginViews(
  store: ViewOffStore,
  views: readonly PluginChatViewMount[],
  reason: PluginViewOff['reason']
): void {
  const current = store.getSettings().pluginViewsOff
  const pluginViewsOff = { ...(isRecord(current) ? current : {}) }
  for (const { viewKey, fingerprint } of views) {
    pluginViewsOff[viewKey] = { fingerprint, reason }
  }
  store.updateSettings({ pluginViewsOff }, { notifyListeners: true })
  try {
    store.flushOrThrow()
  } catch (error) {
    console.error('[plugins] could not save the turned-off chat views:', error)
  }
}

type CloseEvent = { defaultPrevented: boolean }

type RecoveryWindow = {
  on(event: 'unresponsive' | 'responsive', listener: () => void): unknown
  on(event: 'close', listener: (event: CloseEvent) => void): unknown
  isDestroyed(): boolean
}

type RecoveryContents = {
  id: number
  on(event: 'render-process-gone', listener: RenderGoneListener): unknown
  on(event: 'did-navigate' | 'did-finish-load', listener: () => void): unknown
  forcefullyCrashRenderer(): void
}

type RenderGoneListener = (event: unknown, details: { reason: string }) => void

/**
 * Turns off the plugin views a window had mounted when it hangs or loses its renderer. A hung
 * renderer is ended so the window's own crash recovery reloads it, once.
 */
export function installPluginViewFreezeRecovery(options: {
  window: RecoveryWindow
  contents: RecoveryContents
  turnOff(views: readonly PluginChatViewMount[], reason: PluginViewOff['reason']): void
  isQuitting(): boolean
}): { isRestarting(): boolean; dispose(): void } {
  const { window, contents, turnOff, isQuitting } = options
  const { id } = contents
  let restarting = false
  let closing = false
  const take = (): readonly PluginChatViewMount[] => {
    const views = mounted.get(id) ?? []
    mounted.delete(id)
    return views
  }
  const hang = createRendererHangWatch({
    thresholdMs: PLUGIN_VIEW_HANG_MS,
    onHung: () => {
      if (window.isDestroyed()) {
        return
      }
      const views = take()
      if (views.length === 0) {
        return
      }
      turnOff(views, 'froze')
      restarting = true
      contents.forcefullyCrashRenderer()
    }
  })
  const onClose = (event: CloseEvent): void => {
    closing = true
    queueMicrotask(() => {
      if (event.defaultPrevented) {
        closing = false
      }
    })
  }
  const onGone: RenderGoneListener = (_event, details) => {
    hang.responsive()
    const views = take()
    if (views.length > 0 && !closing && !isQuitting() && details.reason !== 'clean-exit') {
      turnOff(views, 'crashed-window')
    }
  }
  window.on('unresponsive', hang.unresponsive)
  window.on('responsive', hang.responsive)
  window.on('close', onClose)
  contents.on('render-process-gone', onGone)
  contents.on('did-navigate', () => {
    mounted.delete(id)
  })
  contents.on('did-finish-load', () => {
    restarting = false
    hang.responsive()
  })
  return {
    isRestarting: () => restarting,
    // The window is gone by now, so only this module's own state is left to drop.
    dispose: () => {
      hang.dispose()
      mounted.delete(id)
    }
  }
}
