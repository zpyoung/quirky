import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, posix, resolve } from 'node:path'
import { z } from 'zod'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import {
  PLUGIN_AGENT_EXTENSION_MAX_BYTES,
  PLUGIN_AGENT_ICON_MAX_BYTES,
  type PluginAgentExtension,
  type PluginAgentHarness,
  type PluginChatViewContribution
} from '../../shared/plugins/plugin-agent-manifest'
import {
  CHAT_VIEW_REQUIRES_FILE,
  PLUGIN_CHAT_VIEW_KIT_MAJORS,
  REACT_INTERNALS_MARKERS
} from '../../shared/plugins/plugin-chat-view'
import { buildPiRpcLaunch } from '../pi/rpc-launch'
import { pluginPiFolder, pluginPiSettingsEnv } from '../pi/rpc-plugin-agent-folder'
import {
  assertContainedPluginFile,
  PLUGIN_PANEL_ENTRY_MAX_BYTES,
  resolveContainedPluginArtifact
} from './plugin-artifact-validation'
import { resolveCommandPath } from './plugin-command-path'
import { MAX_PLUGIN_TOTAL_BYTES } from './plugin-content-hash'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

const REQUIRES_MAX_BYTES = 256 * 1024

const requiresSchema = z.array(z.string())

/** What the files on this host say about one declared agent, before any stored decision. */
export type PluginAgentSubject = {
  kind: 'agent'
  plugin: ValidDiscoveredPlugin
  harness: PluginAgentHarness
  resolvedPath: string | null
  /** Null when the program can't be found or read. */
  fingerprint: string | null
  sharedFolder?: string
  iconDataUrl?: string
}

export type PluginViewSubject = {
  kind: 'view'
  plugin: ValidDiscoveredPlugin
  view: PluginChatViewContribution
  /** Null when `problem` is set. */
  fingerprint: string | null
  problem?: 'contract-unsupported' | 'bundled-react' | 'files-missing'
  /** The entry and style as read, each with its SHA-256. */
  files: readonly (readonly [path: string, sha256: string])[]
  /** Names the view's current files, which a linked folder changes under one fingerprint. */
  contentHash: string
  requires: string[]
}

export type PluginExtensionSubject = {
  kind: 'extension'
  plugin: ValidDiscoveredPlugin
  harness: PluginAgentHarness
  extension: PluginAgentExtension
  /** Both null when the file can't be read. */
  fingerprint: string | null
  sha256: string | null
}

export type PluginSubject = PluginAgentSubject | PluginViewSubject | PluginExtensionSubject

/** The command line as the driver runs it, which is what a person approves. Flags a driver adds for
 *  one chat, such as the session file, aren't part of it. */
export function pluginAgentCommandLine({ driver, command, args }: PluginAgentHarness): string[] {
  if (driver !== 'pi-rpc') {
    return [command, ...args]
  }
  const launch = buildPiRpcLaunch({ command, cwd: '', fullAccess: true, extraArgs: args })
  return [launch.command, ...(launch.args ?? [])]
}

/** The command the host runs to read the program's version, under the same approval. */
export function pluginAgentVersionCommandLine({ command, version }: PluginAgentHarness): string[] {
  return [command, ...version.args]
}

/** Whether the plugin declares anything that is approved part by part. */
export function hasPluginSubjects({ manifest }: ValidDiscoveredPlugin): boolean {
  return Boolean(manifest.contributes.agentHarnesses || manifest.contributes.chatViews)
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

export async function readPluginViewFile(rootDir: string, path: string): Promise<Buffer> {
  return readContained(rootDir, path, PLUGIN_PANEL_ENTRY_MAX_BYTES)
}

export async function readPluginExtensionFile(rootDir: string, path: string): Promise<Buffer> {
  return readContained(rootDir, path, PLUGIN_AGENT_EXTENSION_MAX_BYTES)
}

async function readContained(rootDir: string, path: string, maxBytes: number): Promise<Buffer> {
  return readFile(await resolveContainedPluginArtifact(rootDir, path, maxBytes))
}

async function readIcon(rootDir: string, icon: string): Promise<string | undefined> {
  try {
    const bytes = await readContained(rootDir, icon, PLUGIN_AGENT_ICON_MAX_BYTES)
    const type = icon.endsWith('.svg') ? 'image/svg+xml' : 'image/png'
    return `data:${type};base64,${bytes.toString('base64')}`
  } catch {
    return undefined
  }
}

async function readAgentSubject(
  plugin: ValidDiscoveredPlugin,
  harness: PluginAgentHarness,
  loginEnv: NodeJS.ProcessEnv
): Promise<PluginAgentSubject> {
  const { rootDir } = plugin
  const { command, args } = harness
  const bundled = command.startsWith('./')
  // Relative PATH entries would name a different file in every folder a chat opens in.
  const path = (loginEnv.PATH ?? '').split(':').filter(isAbsolute).join(':')
  let resolvedPath = await resolveCommandPath(command, rootDir, path)
  let programHash: string | null = null
  if (bundled && resolvedPath) {
    try {
      await assertContainedPluginFile(rootDir, resolvedPath, MAX_PLUGIN_TOTAL_BYTES)
      // hash the path the launch gets, never a second reading of `command`.
      programHash = await hashFile(resolvedPath)
    } catch {
      resolvedPath = null
    }
  }
  // A linked folder is run from a copy that moves on every build, so its own path is what counts.
  const location = plugin.devPath ? resolve(plugin.devPath, command) : resolvedPath
  const fingerprint = resolvedPath
    ? `sha256-${digest([
        'agent',
        plugin.pluginKey,
        harness.id,
        harness.driver,
        command,
        args,
        // The host runs these too, to read the version.
        harness.version.args,
        // A bundled program's neighbors can change with its folder while its own bytes don't.
        bundled ? [programHash, location] : resolvedPath
      ])}`
    : null
  const iconDataUrl = harness.icon ? await readIcon(rootDir, harness.icon) : undefined
  return {
    kind: 'agent',
    plugin,
    harness,
    resolvedPath,
    fingerprint,
    ...(harness.driver === 'pi-rpc'
      ? {
          sharedFolder: pluginPiFolder(
            loginEnv,
            pluginPiSettingsEnv(pluginAgentId(plugin.pluginKey, harness.id))
          )
        }
      : {}),
    ...(iconDataUrl ? { iconDataUrl } : {})
  }
}

async function readExtensionSubject(
  plugin: ValidDiscoveredPlugin,
  harness: PluginAgentHarness,
  extension: PluginAgentExtension
): Promise<PluginExtensionSubject> {
  const subject = { kind: 'extension' as const, plugin, harness, extension }
  try {
    const content = await readPluginExtensionFile(plugin.rootDir, extension.entry)
    const sha256 = createHash('sha256').update(content).digest('hex')
    // A linked folder is read by its code too: it runs with the agent's full access.
    const fingerprint = `sha256-${digest(['extension', plugin.pluginKey, harness.id, extension.modules, sha256])}`
    return { ...subject, fingerprint, sha256 }
  } catch {
    return { ...subject, fingerprint: null, sha256: null }
  }
}

async function readRequires(rootDir: string, entry: string): Promise<string[]> {
  const path = posix.join(posix.dirname(entry), CHAT_VIEW_REQUIRES_FILE)
  try {
    const bytes = await readContained(rootDir, path, REQUIRES_MAX_BYTES)
    return requiresSchema.parse(JSON.parse(bytes.toString('utf8')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
}

async function readViewSubject(
  plugin: ValidDiscoveredPlugin,
  view: PluginChatViewContribution
): Promise<PluginViewSubject> {
  const { rootDir, pluginKey, manifest } = plugin
  const subject = { kind: 'view' as const, plugin, view }
  const unavailable = (problem: NonNullable<PluginViewSubject['problem']>): PluginViewSubject => ({
    ...subject,
    fingerprint: null,
    problem,
    files: [],
    contentHash: '',
    requires: []
  })
  const kit = manifest.requires?.chatView
  if (kit === undefined || !PLUGIN_CHAT_VIEW_KIT_MAJORS.includes(kit)) {
    return unavailable('contract-unsupported')
  }
  let files: [string, string][]
  let requires: string[]
  try {
    const entry = await readPluginViewFile(rootDir, view.entry)
    if (REACT_INTERNALS_MARKERS.some((marker) => entry.includes(marker))) {
      return unavailable('bundled-react')
    }
    files = [[view.entry, createHash('sha256').update(entry).digest('hex')]]
    if (view.style) {
      const style = await readPluginViewFile(rootDir, view.style)
      files.push([view.style, createHash('sha256').update(style).digest('hex')])
    }
    requires = await readRequires(rootDir, view.entry)
  } catch {
    return unavailable('files-missing')
  }
  const source = plugin.isDev ? ['linked', plugin.devPath ?? rootDir] : files
  return {
    ...subject,
    fingerprint: `sha256-${digest(['view', pluginKey, view.id, kit, source])}`,
    files,
    contentHash: digest(files),
    requires
  }
}

/** A plugin's declared agents, then their extensions and its views, as this host's files stand now. */
export async function readPluginSubjects(
  plugin: ValidDiscoveredPlugin,
  loginShellEnv: () => Promise<NodeJS.ProcessEnv>
): Promise<PluginSubject[]> {
  const { agentHarnesses = [], chatViews = [] } = plugin.manifest.contributes
  return Promise.all<PluginSubject>([
    ...agentHarnesses.map(async (harness) =>
      readAgentSubject(plugin, harness, await loginShellEnv())
    ),
    ...agentHarnesses.flatMap((harness) =>
      harness.extension ? [readExtensionSubject(plugin, harness, harness.extension)] : []
    ),
    ...chatViews.map((view) => readViewSubject(plugin, view))
  ])
}
