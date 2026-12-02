import { structuredCloneMessageBytes } from '../../shared/plugins/plugin-panel-message-budget'
import type { PluginPanelPush } from '../../shared/plugins/plugin-panel-push'

export const PLUGIN_PANEL_PUSH_MAX_BYTES = 1024 * 1024

/** Fan-out of host-to-panel pushes to the local renderer and RPC subscribers. */
export class PluginPanelPushHub {
  private readonly listeners = new Set<(push: PluginPanelPush) => void>()

  constructor(private readonly log: (message: string) => void = console.warn) {}

  /** Delivers to every listener and returns how many were reached; an
   *  oversize push is dropped and logged. */
  publish(push: PluginPanelPush): number {
    if (
      structuredCloneMessageBytes(push, PLUGIN_PANEL_PUSH_MAX_BYTES) > PLUGIN_PANEL_PUSH_MAX_BYTES
    ) {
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
