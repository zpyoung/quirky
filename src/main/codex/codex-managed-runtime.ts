// Quirky's own Codex follows Codex's latest GitHub release, installed as the same package Codex's own installer uses.

import { join } from 'node:path'
import { z } from 'zod'
import { getMainHttpClient } from '../network/http-client'
import type { ManagedRuntime, ManagedRuntimePin } from '../node-runtime/managed-runtime-release'
import { followLatestRelease } from '../node-runtime/managed-runtime-latest-release'
import { requireRuntimeAnswersVersion } from '../node-runtime/managed-runtime-version-check'
import { parseCodexCliVersion } from '../../shared/codex-cli-installation'

// Why GitHub: the release lists each asset's size and SHA-256 digest in one lookup.
const LATEST_RELEASE = 'https://api.github.com/repos/openai/codex/releases/latest'
const GITHUB_SHA256_DIGEST = /^sha256:([a-fA-F0-9]{64})$/

const releaseSchema = z.object({
  tag_name: z.string().regex(/^rust-v\d+\.\d+\.\d+$/),
  assets: z.array(
    z.object({
      name: z.string(),
      size: z.number().int().positive(),
      browser_download_url: z.string().url(),
      digest: z.string().nullish()
    })
  )
})

/** The package target this host downloads; null where Codex ships no build. */
export function codexManagedTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null
  return cpu && platform === 'darwin' ? `${cpu}-apple-darwin` : null
}

/** What a whole package needs, matching Codex's own installer's completeness check. */
const CODEX_PACKAGE_EXECUTABLES = ['bin/codex', 'bin/codex-code-mode-host', 'codex-path/rg']

async function fetchLatestPin(signal?: AbortSignal): Promise<ManagedRuntimePin | null> {
  const target = codexManagedTarget()
  if (!target) {
    return null
  }
  const { fetch } = getMainHttpClient()
  const response = await fetch(LATEST_RELEASE, {
    headers: { Accept: 'application/vnd.github+json' },
    signal
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Codex release lookup failed (${response.status})`)
  }
  const release = releaseSchema.parse(await response.json())
  const version = release.tag_name.slice('rust-v'.length)
  const name = `codex-package-${target}.tar.gz`
  const asset = release.assets.find((candidate) => candidate.name === name)
  if (!asset) {
    return null
  }
  const digest = asset.digest?.match(GITHUB_SHA256_DIGEST)?.[1]?.toLowerCase()
  if (!digest) {
    throw new Error(`Codex ${version} has no GitHub release digest for ${name}`)
  }
  return {
    version,
    url: asset.browser_download_url,
    archiveSha256: digest,
    archiveBytes: asset.size,
    format: 'tar.gz',
    executables: CODEX_PACKAGE_EXECUTABLES
  }
}

/** The executable inside a Codex release folder; Codex finds its helpers beside it. */
export function codexManagedExecutable(folder: string): string {
  return join(folder, 'bin', 'codex')
}

export const CODEX_MANAGED_RUNTIME: ManagedRuntime = {
  label: 'Codex',
  root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'codex'),
  ...followLatestRelease(fetchLatestPin),
  validate: (folder, pin, signal) =>
    requireRuntimeAnswersVersion(
      codexManagedExecutable(folder),
      'Codex',
      pin.version,
      (answered) => parseCodexCliVersion(answered) === pin.version,
      signal
    )
}
