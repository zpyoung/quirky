import { structuredCloneMessageBytes } from '../../shared/plugins/plugin-panel-message-budget'
import { PluginHostServiceError } from './plugin-host-method-bindings'
import type { PluginPanelPush } from '../../shared/plugins/plugin-panel-push'

export const PLUGIN_PANEL_PUSH_MAX_BYTES = 1024 * 1024

/** Fan-out of host-to-panel pushes to the local renderer and RPC subscribers. */
export class PluginPanelPushHub {
  private readonly listeners = new Set<(push: PluginPanelPush) => void>()

  constructor(private readonly log: (message: string) => void = console.warn) {}

  /** Delivers to every listener and returns how many were reached. An oversize
   *  worker `publish` throws `payload_too_large`; other oversize pushes are
   *  dropped and logged. */
  publish(push: PluginPanelPush): number {
    if (
      structuredCloneMessageBytes(push, PLUGIN_PANEL_PUSH_MAX_BYTES) > PLUGIN_PANEL_PUSH_MAX_BYTES
    ) {
      if (push.kind === 'publish') {
        throw new PluginHostServiceError('payload_too_large', 'panel push exceeds the size limit')
      }
      this.log(`[plugins] dropped oversize ${push.kind} push for ${push.pluginKey}`)
      return 0
    }
    let delivered = 0
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(push)
        delivered += 1
      } catch (error) {
        this.log(`[plugins] panel push listener failed: ${String(error)}`)
      }
    }
    return delivered
  }

  subscribe(listener: (push: PluginPanelPush) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
