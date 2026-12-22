import type { PluginBundledBootstrapCoordinator } from './plugin-bundled-bootstrap-coordinator'

/** Installs the bundled plugins, logging every failure; resolves the reasons instead of rejecting. */
export async function requestBundledPlugins(
  coordinator: PluginBundledBootstrapCoordinator
): Promise<string[]> {
  try {
    const result = await coordinator.request()
    return (result?.errors ?? []).map(({ pluginKey, error }) => {
      console.warn(`[plugins] failed to publish bundled ${pluginKey}:`, error)
      return `${pluginKey}: ${error}`
    })
  } catch (error) {
    console.warn('[plugins] failed to bootstrap bundled plugins:', error)
    return [error instanceof Error ? error.message : String(error)]
  }
}
