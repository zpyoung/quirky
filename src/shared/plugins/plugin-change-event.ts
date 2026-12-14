export type PluginChangeEvent = {
  /** True only when declarative contribution catalogs were reconciled. */
  contentPacksChanged: boolean
  pluginKey?: string
  generation?: string
  revision?: string
  changedPanelIds?: string[]
  reason?: 'activation' | 'reload'
}
