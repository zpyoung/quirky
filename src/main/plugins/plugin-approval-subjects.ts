import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, posix } from 'node:path'
import { z } from 'zod'
import {
  PLUGIN_AGENT_ICON_MAX_BYTES,
  type PluginAgentHarness,
  type PluginChatViewContribution
} from '../../shared/plugins/plugin-agent-manifest'
import { buildPiRpcLaunch } from '../pi/rpc-launch'
import {
  PLUGIN_PANEL_ENTRY_MAX_BYTES,
  resolveContainedPluginArtifact
} from './plugin-artifact-validation'
import { resolveCommandPath } from './plugin-command-path'
import { MAX_PLUGIN_TOTAL_BYTES } from './plugin-content-hash'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

const REQUIRES_FILE = 'chat-view.requires.json'
const REQUIRES_MAX_BYTES = 256 * 1024
// The names React 18 and 19 give the internals every bundled copy of it carries.
const REACT_INTERNALS_MARKERS = [
  '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED',
  '__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE'
]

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
  problem?: 'bundled-react' | 'files-missing'
  /** Names the view's current files, which a linked folder changes under one fingerprint. */
  contentHash: string
  requires: string[]
}

export type PluginSubject = PluginAgentSubject | PluginViewSubject

/** The command line as the driver runs it, which is what a person approves. Flags a driver adds for
 *  one chat, such as the session file, aren't part of it. */
export function pluginAgentCommandLine({ driver, command, args }: PluginAgentHarness): string[] {
  if (driver !== 'pi-rpc') {
    return [command, ...args]
  }
  const launch = buildPiRpcLaunch({ command, cwd: '', fullAccess: true, extraArgs: args })
  return [launch.command, ...(launch.args ?? [])]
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
      programHash = await hashFile(
        await resolveContainedPluginArtifact(rootDir, command.slice(2), MAX_PLUGIN_TOTAL_BYTES)
      )
    } catch {
      resolvedPath = null
    }
  }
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
        // A bundled program's folder changes with every plugin release; its bytes say what changed.
        bundled ? programHash : resolvedPath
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
          sharedFolder: loginEnv.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.pi', 'agent')
        }
      : {}),
    ...(iconDataUrl ? { iconDataUrl } : {})
  }
}

async function readRequires(rootDir: string, entry: string): Promise<string[]> {
  const path = posix.join(posix.dirname(entry), REQUIRES_FILE)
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
  const unavailable = (problem: 'bundled-react' | 'files-missing'): PluginViewSubject => ({
    ...subject,
    fingerprint: null,
    problem,
    contentHash: '',
    requires: []
  })
  let files: [string, string][]
  let requires: string[]
  try {
    const entry = await readContained(rootDir, view.entry, PLUGIN_PANEL_ENTRY_MAX_BYTES)
    if (REACT_INTERNALS_MARKERS.some((marker) => entry.includes(marker))) {
      return unavailable('bundled-react')
    }
    files = [[view.entry, createHash('sha256').update(entry).digest('hex')]]
    if (view.style) {
      const style = await readContained(rootDir, view.style, PLUGIN_PANEL_ENTRY_MAX_BYTES)
      files.push([view.style, createHash('sha256').update(style).digest('hex')])
    }
    requires = await readRequires(rootDir, view.entry)
  } catch {
    return unavailable('files-missing')
  }
  const source = plugin.isDev ? ['linked', plugin.devPath ?? rootDir] : files
  return {
    ...subject,
    fingerprint: `sha256-${digest(['view', pluginKey, view.id, manifest.requires?.chatView, source])}`,
    contentHash: digest(files),
    requires
  }
}

/** A plugin's declared agents, then its views, as this host's files stand now. */
export async function readPluginSubjects(
  plugin: ValidDiscoveredPlugin,
  loginShellEnv: () => Promise<NodeJS.ProcessEnv>
): Promise<PluginSubject[]> {
  const { agentHarnesses = [], chatViews = [] } = plugin.manifest.contributes
  return Promise.all<PluginSubject>([
    ...agentHarnesses.map(async (harness) =>
      readAgentSubject(plugin, harness, await loginShellEnv())
    ),
    ...chatViews.map((view) => readViewSubject(plugin, view))
  ])
}
