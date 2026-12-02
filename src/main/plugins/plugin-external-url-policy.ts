import { realpath, stat } from 'node:fs/promises'
import { basename, extname, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export type ExternalUrlDecision = { ok: true; url: string } | { ok: false; code: 'url_not_allowed' }

const REFUSED = { ok: false, code: 'url_not_allowed' } as const

const EXECUTABLE_EXTENSIONS = new Set([
  '.command',
  '.terminal',
  '.tool',
  '.sh',
  '.zsh',
  '.bash',
  '.pkg',
  '.dmg',
  '.workflow',
  '.scpt',
  '.applescript'
])

const ANY_EXECUTE_BIT = 0o111

/** True only for well-formed http: and https: URLs. */
export function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function insideAppBundle(path: string): boolean {
  let current = path
  for (;;) {
    if (extname(basename(current)).toLowerCase() === '.app') {
      return true
    }
    const parent = dirname(current)
    if (parent === current) {
      return false
    }
    current = parent
  }
}

async function decideFileUrl(url: string): Promise<ExternalUrlDecision> {
  try {
    const resolved = await realpath(fileURLToPath(url))
    if (insideAppBundle(resolved)) {
      return REFUSED
    }
    if (EXECUTABLE_EXTENSIONS.has(extname(resolved).toLowerCase())) {
      return REFUSED
    }
    const info = await stat(resolved)
    if (info.isFile() && (info.mode & ANY_EXECUTE_BIT) !== 0) {
      return REFUSED
    }
    return { ok: true, url }
  } catch {
    return REFUSED
  }
}

/** Decides whether a plugin may hand `url` to the OS; only http(s) and inert local files pass. */
export async function decideExternalUrl(url: string): Promise<ExternalUrlDecision> {
  let protocol: string
  try {
    protocol = new URL(url).protocol
  } catch {
    return REFUSED
  }
  if (protocol === 'http:' || protocol === 'https:') {
    return { ok: true, url }
  }
  if (protocol === 'file:') {
    return decideFileUrl(url)
  }
  return REFUSED
}
