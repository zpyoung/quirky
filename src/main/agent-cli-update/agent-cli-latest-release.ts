import { z } from 'zod'
import { isValidAppVersion } from '../../shared/app-version'
import { claudeUpdateChannel, readClaudePublishedVersion } from '../claude/claude-managed-runtime'
import { getMainHttpClient } from '../network/http-client'
import { homebrewCliUpdate, type AgentCliReleaseSource } from './agent-cli-update-plans'

const RELEASE_TIMEOUT_MS = 10_000
const REFRESH_MS = 60 * 60_000
const RETRY_MS = 5 * 60_000
const ACP_REGISTRY = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
const AGY_MANIFESTS =
  'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
const VERSION = z.object({ version: z.string().refine(isValidAppVersion) })
const TAG = z.object({ tag_name: z.string() })
const BREW_FORMULA = z.object({
  versions: z.object({ stable: z.string().refine(isValidAppVersion) })
})
const ACP_RELEASES = z.object({
  agents: z.array(z.object({ id: z.string(), version: z.unknown() }))
})

type ReleaseRead = { version: string | null; expiresAt: number; pending?: Promise<string | null> }
const releases = new Map<string, ReleaseRead>()

async function fetchJson(url: string): Promise<unknown> {
  const response = await getMainHttpClient().fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(RELEASE_TIMEOUT_MS)
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Release lookup returned HTTP ${response.status}`)
  }
  return response.json()
}

function cachedRelease(key: string, read: () => Promise<string | null>): Promise<string | null> {
  let entry = releases.get(key)
  if (!entry) {
    entry = { version: null, expiresAt: 0 }
    releases.set(key, entry)
  }
  const release = entry
  if (Date.now() < release.expiresAt) {
    return Promise.resolve(release.version)
  }
  release.pending ??= read()
    .then((version) => {
      release.version = version ?? release.version
      release.expiresAt = Date.now() + (version ? REFRESH_MS : RETRY_MS)
      return release.version
    })
    .catch(() => {
      release.expiresAt = Date.now() + RETRY_MS
      return release.version
    })
    .finally(() => delete release.pending)
  return release.pending
}

function versionAt(url: string): Promise<string | null> {
  return cachedRelease(url, async () => VERSION.parse(await fetchJson(url)).version)
}

function npmRelease(name: string, tag = 'latest'): Promise<string | null> {
  return versionAt(`https://registry.npmjs.org/${name.replace('/', '%2f')}/${tag}`)
}

function githubRelease(repo: string, tagPrefix = 'v'): Promise<string | null> {
  const url = `https://api.github.com/repos/${repo}/releases/latest`
  return cachedRelease(url, async () => {
    const { tag_name: tag } = TAG.parse(await fetchJson(url))
    const version = tag.startsWith(tagPrefix) ? tag.slice(tagPrefix.length) : tag
    return /^\d+\.\d+\.\d+$/.test(version) ? version : null
  })
}

function brewRelease(keg: string, cask: boolean): Promise<string | null> {
  const url = `https://formulae.brew.sh/api/${cask ? 'cask' : 'formula'}/${encodeURIComponent(keg)}.json`
  if (!cask) {
    return cachedRelease(url, async () => BREW_FORMULA.parse(await fetchJson(url)).versions.stable)
  }
  return versionAt(url)
}

export async function latestAgentCliRelease(
  source: AgentCliReleaseSource,
  realPath: string,
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  switch (source.kind) {
    case 'claude': {
      const brew = homebrewCliUpdate(realPath)
      if (brew?.cask && (brew.keg === 'claude-code' || brew.keg === 'claude-code@latest')) {
        return brewRelease(brew.keg, true)
      }
      const channel = await claudeUpdateChannel(env)
      if (realPath.includes('/node_modules/')) {
        return npmRelease('@anthropic-ai/claude-code', channel)
      }
      return cachedRelease(`claude:${channel}`, async () => {
        const version = await readClaudePublishedVersion(
          channel,
          AbortSignal.timeout(RELEASE_TIMEOUT_MS)
        )
        return isValidAppVersion(version) ? version : null
      })
    }
    case 'codex': {
      const brew = homebrewCliUpdate(realPath)
      if (brew?.keg === 'codex') {
        return brewRelease(brew.keg, brew.cask)
      }
      return realPath.includes('/node_modules/')
        ? npmRelease('@openai/codex')
        : githubRelease('openai/codex', 'rust-v')
    }
    case 'npm':
      return npmRelease(source.name, source.tag)
    case 'github':
      return githubRelease(source.repo)
    case 'acp':
      return cachedRelease(`acp:${source.id}`, async () => {
        const registry = ACP_RELEASES.parse(await fetchJson(ACP_REGISTRY))
        const version = registry.agents.find(({ id }) => id === source.id)?.version
        return typeof version === 'string' && isValidAppVersion(version) ? version : null
      })
    case 'agy': {
      const cpu = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'amd64' : null
      return cpu ? versionAt(`${AGY_MANIFESTS}/darwin_${cpu}.json`) : null
    }
  }
}
