// Quirky's own Claude Code follows the user's Claude update channel; chats prefer the user's own install.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { isClaudeManifestSignatureValid } from './claude-manifest-signature'
import { getMainHttpClient } from '../network/http-client'
import type { ManagedRuntime, ManagedRuntimePin } from '../node-runtime/managed-runtime-release'
import { followLatestRelease } from '../node-runtime/managed-runtime-latest-release'
import { requireRuntimeAnswersVersion } from '../node-runtime/managed-runtime-version-check'

const RELEASES = 'https://downloads.claude.ai/claude-code-releases'
const MANAGED_SETTINGS_DIRECTORY = '/Library/Application Support/ClaudeCode'

const manifestSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  platforms: z.record(
    z.string(),
    z.object({
      binary: z.string().regex(/^claude$/),
      checksum: z.string().regex(/^[a-f0-9]{64}$/),
      size: z.number().int().positive()
    })
  )
})

/** The release folder name this host downloads; null where Claude ships no native build. */
export function claudeManagedPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  return platform === 'darwin' && (arch === 'x64' || arch === 'arm64') ? `darwin-${arch}` : null
}

type ClaudeUpdateChannel = 'latest' | 'stable'

const channelSettingsSchema = z.object({
  autoUpdatesChannel: z.enum(['latest', 'stable']).optional()
})

/** Claude's own `autoUpdatesChannel`; managed settings win over the user's, and Claude defaults to latest. */
export async function claudeUpdateChannel(
  env: NodeJS.ProcessEnv = process.env
): Promise<ClaudeUpdateChannel> {
  const configDir = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude')
  const channels = await Promise.all(
    [
      join(configDir, 'settings.json'),
      join(MANAGED_SETTINGS_DIRECTORY, 'managed-settings.json')
    ].map(async (path) => {
      try {
        return channelSettingsSchema.safeParse(JSON.parse(await readFile(path, 'utf8'))).data
          ?.autoUpdatesChannel
      } catch {
        return undefined
      }
    })
  )
  return channels.findLast((channel) => channel !== undefined) ?? 'latest'
}

/** Version published by Anthropic for this channel, independent of Quirky's managed pin. */
export async function readClaudePublishedVersion(
  channel: ClaudeUpdateChannel,
  signal?: AbortSignal
): Promise<string> {
  const response = await getMainHttpClient().fetch(`${RELEASES}/${channel}`, { signal })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Claude release lookup failed (${response.status})`)
  }
  return (await response.text()).trim()
}

async function fetchLatestPin(signal?: AbortSignal): Promise<ManagedRuntimePin | null> {
  const platform = claudeManagedPlatform()
  if (!platform) {
    return null
  }
  const { fetch } = getMainHttpClient()
  const version = await readClaudePublishedVersion(await claudeUpdateChannel(), signal)
  const manifestResponse = await fetch(`${RELEASES}/${encodeURIComponent(version)}/manifest.json`, {
    signal
  })
  if (!manifestResponse.ok) {
    throw new Error(`Claude ${version} manifest lookup failed (${manifestResponse.status})`)
  }
  const manifestBytes = Buffer.from(await manifestResponse.arrayBuffer())
  const signatureResponse = await fetch(
    `${RELEASES}/${encodeURIComponent(version)}/manifest.json.sig`,
    {
      signal
    }
  )
  if (
    !signatureResponse.ok ||
    !isClaudeManifestSignatureValid(manifestBytes, await signatureResponse.text())
  ) {
    throw new Error(`Claude ${version} manifest is not signed by Anthropic's release key`)
  }
  const manifest = manifestSchema.parse(JSON.parse(manifestBytes.toString('utf8')))
  const build = manifest.platforms[platform]
  if (manifest.version !== version || !build) {
    return null
  }
  return {
    version,
    url: `${RELEASES}/${version}/${platform}/${build.binary}`,
    archiveSha256: build.checksum,
    archiveBytes: build.size,
    format: 'file',
    members: [{ path: build.binary, sha256: build.checksum, bytes: build.size }]
  }
}

/** The executable inside a Claude release folder. */
export function claudeManagedExecutable(folder: string): string {
  return join(folder, 'claude')
}

export const CLAUDE_MANAGED_RUNTIME: ManagedRuntime = {
  label: 'Claude',
  root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'claude'),
  ...followLatestRelease(fetchLatestPin),
  validate: (folder, pin, signal) =>
    requireRuntimeAnswersVersion(
      claudeManagedExecutable(folder),
      'Claude',
      pin.version,
      (answered) => answered.startsWith(pin.version),
      signal
    )
}
