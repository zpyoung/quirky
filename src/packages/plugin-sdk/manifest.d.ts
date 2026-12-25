import type { LiveResourceDeclaration, LiveResourceRead } from './live-resources.js'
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
        contributes: {
          commands: { id: string; title: string }[]
          agentHarnesses?: {
            id: string
            title: string
            icon?: string
            driver: 'pi-rpc' | 'acp' | 'pi-durable'
            command: string
            args: string[]
            version: { args: string[]; label: string; supported: string }
            install?: string
            extension?: { entry: string; modules: string[] }
          }[]
          chatViews?: {
            id: string
            title: string
            entry: string
            style?: string
            defaultFor: string[]
          }[]
          liveResources?: LiveResourceDeclaration[]
          liveResourceReads?: LiveResourceRead[]
          resourceViews?: { consumers: string[] }
        }
      }
    }
  | { ok: false; error: string }
