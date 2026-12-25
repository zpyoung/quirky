import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
  PLUGIN_AGENT_EXTENSION_MAX_BYTES,
  PLUGIN_AGENT_ICON_MAX_BYTES
} from '../../shared/plugins/plugin-agent-manifest'
import type { PluginManifest } from '../../shared/plugins/plugin-manifest'
import { parsePluginVmRecipeArtifact } from '../../shared/plugins/plugin-vm-recipe-artifact'

export type PluginArtifactValidationResult = { ok: true } | { ok: false; error: string }

export const PLUGIN_PANEL_ENTRY_MAX_BYTES = 10 * 1024 * 1024
export const PLUGIN_WORKER_ENTRY_MAX_BYTES = 50 * 1024 * 1024
const PLUGIN_ICON_MAX_BYTES = 2 * 1024 * 1024
export const PLUGIN_LANGUAGE_PACK_MAX_BYTES = 5 * 1024 * 1024
export const PLUGIN_VM_RECIPE_MAX_BYTES = 256 * 1024
const PLUGIN_AGENT_PROFILE_MAX_BYTES = 1024 * 1024

/** An optional one is approved apart from the agents, which work without it. */
type DeclaredArtifact = { label: string; path: string; maxBytes: number; optional?: true }

class PluginArtifactEscapeError extends Error {}

function declaredFile(
  label: string,
  path: string | undefined,
  maxBytes: number
): DeclaredArtifact[] {
  return path === undefined ? [] : [{ label, path, maxBytes }]
}

/** One line per contribution family that names a file. */
function declaredArtifactPaths(manifest: PluginManifest): DeclaredArtifact[] {
  const c = manifest.contributes
  return [
    ...declaredFile('icon', manifest.icon, PLUGIN_ICON_MAX_BYTES),
    ...declaredFile('worker entry', manifest.main, PLUGIN_WORKER_ENTRY_MAX_BYTES),
    ...declaredFile('profile setup', manifest.profileSetup, PLUGIN_WORKER_ENTRY_MAX_BYTES),
    ...c.panels.flatMap((panel) =>
      declaredFile(`panel "${panel.id}" entry`, panel.entry, PLUGIN_PANEL_ENTRY_MAX_BYTES)
    ),
    ...(manifest.workflowPanels ?? []).flatMap(({ workflowId, entry }) =>
      declaredFile(`workflow panel "${workflowId}" entry`, entry, PLUGIN_PANEL_ENTRY_MAX_BYTES)
    ),
    ...c.languagePacks.flatMap((pack) =>
      declaredFile(`language pack "${pack.locale}"`, pack.path, PLUGIN_LANGUAGE_PACK_MAX_BYTES)
    ),
    ...c.vmRecipes.flatMap((recipe) =>
      declaredFile('VM recipe', recipe.path, PLUGIN_VM_RECIPE_MAX_BYTES)
    ),
    ...c.agents.flatMap((agent) =>
      declaredFile('agent profile', agent.path, PLUGIN_AGENT_PROFILE_MAX_BYTES)
    ),
    ...(c.agentHarnesses ?? []).flatMap((harness) =>
      declaredFile(`agent "${harness.id}" icon`, harness.icon, PLUGIN_AGENT_ICON_MAX_BYTES)
    ),
    ...[
      ...(c.agentHarnesses ?? []).flatMap(({ id, extension }) =>
        declaredFile(`agent "${id}" extension`, extension?.entry, PLUGIN_AGENT_EXTENSION_MAX_BYTES)
      ),
      ...(c.chatViews ?? []).flatMap(({ id, entry, style }) => [
        ...declaredFile(`chat view "${id}" entry`, entry, PLUGIN_PANEL_ENTRY_MAX_BYTES),
        ...declaredFile(`chat view "${id}" style`, style, PLUGIN_PANEL_ENTRY_MAX_BYTES)
      ])
    ].map((artifact) => ({ ...artifact, optional: true as const }))
  ]
}

export async function resolveContainedPluginArtifact(
  rootDir: string,
  relativePath: string,
  maxBytes = PLUGIN_WORKER_ENTRY_MAX_BYTES
): Promise<string> {
  const rootReal = await realpath(resolve(rootDir))
  return resolvePathFromRealRoot(rootDir, rootReal, relativePath, maxBytes)
}

export async function readContainedPluginArtifactText(
  rootDir: string,
  relativePath: string,
  maxBytes: number,
  expectedHash?: string
): Promise<string> {
  const artifact = await resolveContainedPluginArtifact(rootDir, relativePath, maxBytes)
  const chunks: Buffer[] = []
  const hash = expectedHash === undefined ? undefined : createHash('sha256')
  let totalBytes = 0
  for await (const chunk of createReadStream(artifact)) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += bytes.byteLength
    if (totalBytes > maxBytes) {
      throw new Error(`exceeds the ${maxBytes}-byte artifact limit`)
    }
    hash?.update(bytes)
    chunks.push(bytes)
  }
  if (hash && hash.digest('hex') !== expectedHash) {
    throw new Error(`artifact hash mismatch: ${relativePath}`)
  }
  return Buffer.concat(chunks, totalBytes).toString('utf8')
}

/** Refuses an absolute `path` whose real file isn't a regular file inside the plugin and within
 *  `maxBytes`; returns that real file. */
export async function assertContainedPluginFile(
  rootDir: string,
  path: string,
  maxBytes: number
): Promise<string> {
  return containedRealFile(await realpath(resolve(rootDir)), path, maxBytes)
}

async function resolvePathFromRealRoot(
  rootDir: string,
  rootReal: string,
  relativePath: string,
  maxBytes: number
): Promise<string> {
  return containedRealFile(rootReal, resolve(rootDir, ...relativePath.split(/[\\/]/)), maxBytes)
}

async function containedRealFile(
  rootReal: string,
  path: string,
  maxBytes: number
): Promise<string> {
  const artifactReal = await realpath(path)
  const fromRoot = relative(rootReal, artifactReal)
  if (
    fromRoot.length === 0 ||
    isAbsolute(fromRoot) ||
    fromRoot === '..' ||
    fromRoot.startsWith(`..${sep}`)
  ) {
    throw new PluginArtifactEscapeError('resolves outside the plugin directory')
  }
  const artifactStat = await stat(artifactReal)
  if (!artifactStat.isFile()) {
    throw new Error('is not a regular file')
  }
  if (artifactStat.size > maxBytes) {
    throw new Error(`exceeds the ${maxBytes}-byte artifact limit`)
  }
  return artifactReal
}

/** Presence and containment checks are bounded by the manifest's declared artifacts. */
export async function validateDeclaredPluginArtifacts(
  rootDir: string,
  manifest: PluginManifest,
  tolerates: (artifact: DeclaredArtifact, error: unknown) => boolean = () => false
): Promise<PluginArtifactValidationResult> {
  const artifacts = declaredArtifactPaths(manifest)
  if (artifacts.length === 0) {
    return { ok: true }
  }
  const checkedLimits = new Map<string, number>()
  let rootReal: string
  try {
    rootReal = await realpath(resolve(rootDir))
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  for (const artifact of artifacts) {
    const path = artifact.path.replaceAll('\\', '/')
    if ((checkedLimits.get(path) ?? Infinity) <= artifact.maxBytes) {
      continue
    }
    checkedLimits.set(path, artifact.maxBytes)
    try {
      await resolvePathFromRealRoot(rootDir, rootReal, path, artifact.maxBytes)
    } catch (error) {
      if (tolerates(artifact, error)) {
        continue
      }
      return {
        ok: false,
        error: `${artifact.label} ${artifact.path}: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
  return { ok: true }
}

/** Lets an unusable view or extension file through, so agents keep working; one outside the folder still fails. */
export async function validateDiscoveredPluginArtifacts(
  rootDir: string,
  manifest: PluginManifest
): Promise<PluginArtifactValidationResult> {
  return validateDeclaredPluginArtifacts(
    rootDir,
    manifest,
    ({ optional }, error) => optional === true && !(error instanceof PluginArtifactEscapeError)
  )
}

/** Parses declared VM recipe artifacts at the immutable install boundary. */
export async function validatePluginInstallContent(
  rootDir: string,
  manifest: PluginManifest
): Promise<PluginArtifactValidationResult> {
  const vmRecipeIds = new Set<string>()
  for (const contribution of manifest.contributes.vmRecipes) {
    try {
      const recipe = parsePluginVmRecipeArtifact(
        await readContainedPluginArtifactText(
          rootDir,
          contribution.path,
          PLUGIN_VM_RECIPE_MAX_BYTES
        )
      )
      if (vmRecipeIds.has(recipe.id)) {
        throw new Error(`duplicate VM recipe id "${recipe.id}"`)
      }
      vmRecipeIds.add(recipe.id)
    } catch (error) {
      return {
        ok: false,
        error: `VM recipe ${contribution.path}: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
  return { ok: true }
}
