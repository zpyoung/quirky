export declare const PLUGIN_V2_CONTRACTS: ReadonlyMap<string, number>
export declare function satisfiesQuirkyEngineRange(hostVersion: string, range: string): boolean
export declare function parsePluginManifest(raw: unknown):
  | {
      ok: true
      manifest: {
        publisher: string
        id: string
        version: string
        pluginApi: 1 | 2
        engines: { quirky: string }
        workflowPanels?: { workflowId: string; entry: string }[]
        contributes: { commands: { id: string; title: string }[] }
      }
    }
  | { ok: false; error: string }
