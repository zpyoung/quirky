import {
  PLUGIN_PANEL_ENTRY_MAX_BYTES,
  readContainedPluginArtifactText
} from './plugin-artifact-validation'
import { hashPluginTree, type PluginFileHashCapture } from './plugin-content-hash'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

export type HashAddressedPluginContent = {
  rootDir: string
  contentHash: string | null
}

export type PluginContentIntegrityResult = { ok: true } | { ok: false; error: string }

/** Whether a computed tree hash is the recorded identity. Early P0 installs used a
 * 128-bit SHA-256 prefix as the directory name; new installs use the full digest. */
export function pluginTreeHashMatches(actual: string, expected: string): boolean {
  return actual === expected || (expected.length === 32 && actual.startsWith(expected))
}

/** Dev trees are intentionally mutable; installed hash-addressed trees are not. */
export async function verifyHashAddressedPluginContent(
  plugin: HashAddressedPluginContent,
  fileHashes?: PluginFileHashCapture
): Promise<PluginContentIntegrityResult> {
  if (plugin.contentHash === null) {
    return { ok: true }
  }
  const actual = await hashPluginTree(plugin.rootDir, fileHashes)
  if (!actual.ok) {
    return { ok: false, error: actual.error }
  }
  if (!pluginTreeHashMatches(actual.hash, plugin.contentHash)) {
    return {
      ok: false,
      error: `content hash mismatch (expected ${plugin.contentHash}, got ${actual.hash})`
    }
  }
  return { ok: true }
}

type VerifiablePluginContent = HashAddressedPluginContent &
  Pick<ValidDiscoveredPlugin, 'pluginKey'> &
  Partial<Pick<ValidDiscoveredPlugin, 'isDev' | 'manifest'>>

type CachedVerification = {
  result: Promise<PluginContentIntegrityResult>
  panelHashes?: ReadonlyMap<string, string>
}

/** Deduplicates the first lazy verification for each discovered install. */
export class PluginContentVerifier {
  private readonly verifications = new Map<string, CachedVerification>()

  clear(): void {
    this.verifications.clear()
  }

  async verify(plugin: VerifiablePluginContent): Promise<void> {
    await this.verifyContent(plugin)
  }

  async readWorkflowPanel(
    plugin: ValidDiscoveredPlugin,
    workflowId: string
  ): Promise<string | null> {
    const panel = plugin.manifest.workflowPanels?.find((panel) => panel.workflowId === workflowId)
    if (!panel) {
      return null
    }
    const hashes = plugin.isDev ? plugin.workflowPanelHashes : await this.verifyContent(plugin)
    const hash = hashes?.get(panel.entry)
    if (!hash) {
      throw new Error(`missing verified workflow panel artifact: ${panel.entry}`)
    }
    return readContainedPluginArtifactText(
      plugin.rootDir,
      panel.entry,
      PLUGIN_PANEL_ENTRY_MAX_BYTES,
      hash
    )
  }

  private async verifyContent(
    plugin: VerifiablePluginContent
  ): Promise<ReadonlyMap<string, string> | undefined> {
    // Why: a refresh can replace one same-key install while its old hash is
    // still being verified. Cache by immutable content identity, never key.
    const identity = JSON.stringify([plugin.pluginKey, plugin.rootDir, plugin.contentHash])
    const panels =
      !plugin.isDev && plugin.contentHash !== null ? plugin.manifest?.workflowPanels : undefined
    let verification = this.verifications.get(identity)
    if (!verification || (panels && !verification.panelHashes)) {
      const capture = panels
        ? { hashes: new Map<string, string>(), paths: new Set(panels.map((panel) => panel.entry)) }
        : undefined
      verification = {
        result: verifyHashAddressedPluginContent(plugin, capture),
        panelHashes: capture?.hashes
      }
      this.verifications.set(identity, verification)
    }
    const result = await verification.result
    if (!result.ok) {
      if (this.verifications.get(identity) === verification) {
        this.verifications.delete(identity)
      }
      throw new Error(`plugin ${plugin.pluginKey} failed integrity verification: ${result.error}`)
    }
    return verification.panelHashes
  }
}
