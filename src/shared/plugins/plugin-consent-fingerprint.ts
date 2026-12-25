import { createHash } from 'node:crypto'
import { canonicalizeCapabilitySet } from './plugin-capabilities'
import type { PluginManifest } from './plugin-manifest'
import type { PluginServiceContribution } from './plugin-service-manifest'
import { PARTS_ONLY_CONSENT_PREFIX } from './plugin-consent-state'

type PluginConsentSubject = Pick<PluginManifest, 'capabilities' | 'main'> & {
  pluginApi?: number
  requires?: PluginManifest['requires']
  profileSetup?: PluginManifest['profileSetup']
  workflowPanels?: PluginManifest['workflowPanels']
  dataSchema?: PluginManifest['dataSchema']
  contributes?: Partial<
    Pick<PluginManifest['contributes'], 'keybindings' | 'vmRecipes' | 'agents'> & {
      services: Pick<PluginServiceContribution, 'id' | 'command' | 'args' | 'env'>[]
    }
  >
}

export function hasInstructionalPluginContributions(manifest: PluginConsentSubject): boolean {
  const contributions = manifest.contributes
  return Boolean(
    contributions &&
    ((contributions.keybindings?.length ?? 0) > 0 ||
      (contributions.vmRecipes?.length ?? 0) > 0 ||
      (contributions.agents?.length ?? 0) > 0)
  )
}

const PARTS_ONLY_FAMILIES = ['agentHarnesses', 'chatViews']
const PARTS_ONLY_CONTRACTS = ['agentHarness', 'agentHarness.durable', 'chatView']
const PARTS_ONLY_CAPABILITIES: readonly string[] = ['agentHarness:run', 'chatView:appCode']

/** Whether everything the plugin declares is approved part by part: agents and chat views. */
function hasOnlySeparatelyApprovedParts(manifest: PluginConsentSubject): boolean {
  const { main, profileSetup, workflowPanels, dataSchema, requires, capabilities } = manifest
  const declared = Object.entries(manifest.contributes ?? {}).filter(
    ([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0)
  )
  return (
    [main, profileSetup, workflowPanels, dataSchema].every((part) => part === undefined) &&
    declared.length > 0 &&
    declared.every(([family]) => PARTS_ONLY_FAMILIES.includes(family)) &&
    Object.keys(requires ?? {}).every((name) => PARTS_ONLY_CONTRACTS.includes(name)) &&
    capabilities.every(({ kind }) => PARTS_ONLY_CAPABILITIES.includes(kind))
  )
}

/**
 * Consent covers both the declared host capabilities and whether the plugin
 * executes trusted Node code. A panel-only update that adds `main` crosses a
 * trust boundary even when its capability list is unchanged.
 */
export function canonicalizePluginConsent(
  manifest: PluginConsentSubject,
  contentIdentity?: string
): string {
  const capabilities = canonicalizeCapabilitySet(manifest.capabilities)
  const revision = manifest.pluginApi === 2 ? `\0api2:${contentIdentity ?? 'unresolved'}` : ''
  const workerIdentity = manifest.main === undefined ? '' : '\0trusted-node-worker'
  // Instructional bytes execute later under user or agent authority, so
  // approval is bound to their immutable install/dev-tree identity.
  const instructionalIdentity = hasInstructionalPluginContributions(manifest)
    ? `\0instructional-content:${contentIdentity ?? 'unresolved'}`
    : ''
  // Appended only when non-empty so manifests without services keep their existing fingerprint.
  const services = manifest.contributes?.services ?? []
  const serviceIdentity =
    services.length > 0
      ? `\0services:${JSON.stringify(
          services.map((service) => [
            service.id,
            service.command,
            service.args,
            [...service.env].sort()
          ])
        )}`
      : ''
  return `${revision}${capabilities}${workerIdentity}${instructionalIdentity}${serviceIdentity}`
}

export function fingerprintPluginConsent(
  manifest: PluginConsentSubject,
  contentIdentity?: string
): string {
  const prefix = hasOnlySeparatelyApprovedParts(manifest) ? PARTS_ONLY_CONSENT_PREFIX : ''
  return `${prefix}sha256-${createHash('sha256')
    .update(canonicalizePluginConsent(manifest, contentIdentity))
    .digest('base64')}`
}
