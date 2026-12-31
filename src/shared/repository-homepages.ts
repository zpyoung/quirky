import {
  foldWwwHostAlias,
  normalizeGitHubRemoteHost,
  normalizeGitLabRemoteHost
} from './git-remote-host-alias'
import { parseGitRemoteVerboseOutput } from './git-remote-identity'

export type RepositoryHomepage = {
  remoteName: string
  url: string
  provider: 'github' | 'gitlab' | 'bitbucket' | 'azure' | 'codeberg' | 'other'
}

type Destination = Omit<RepositoryHomepage, 'remoteName'>

const REMOTE_NAME = /^[a-z0-9][a-z0-9._-]*$/i
const UNSAFE_URL_TEXT = /[\s\\\p{Cc}\p{Cf}]/u
const WEB_URL = /^https?:\/\/([^/?#]+)(\/[^?#]*)?(?:[?#]|$)/i
const PAGES_HOST = /(?:^|\.)(?:github\.io|gitlab\.io|bitbucket\.io|codeberg\.page|pages\.dev)$/
const SSH_URL = /^ssh:\/\/[^/?#]+(\/[^?#]+)$/i
const SCP_URL = /^(?:[^@:/?#]+@)?([a-z0-9.-]+):\/?([^?#]+)$/i

function validHostname(host: string): boolean {
  // URL parses IPv6 literals; validate DNS labels separately because URL is permissive about them.
  return (
    host.startsWith('[') ||
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/i.test(
      host
    )
  )
}

function pathSegments(path: string): string[] | undefined {
  const segments = path.slice(1).replace(/\/$/, '').split('/')
  for (const segment of segments) {
    try {
      const decoded = decodeURIComponent(segment)
      if (
        !decoded ||
        /[\\\p{Cc}\p{Cf}]/u.test(decoded) ||
        decoded.split('/').some((part) => !part || part === '.' || part === '..')
      ) {
        return undefined
      }
    } catch {
      return undefined
    }
  }
  return segments
}

function hostedProvider(host: string): RepositoryHomepage['provider'] {
  switch (host) {
    case 'github.com':
      return 'github'
    case 'gitlab.com':
      return 'gitlab'
    case 'bitbucket.org':
      return 'bitbucket'
    case 'codeberg.org':
      return 'codeberg'
    default:
      return 'other'
  }
}

function foldWebHostAlias(host: string): string {
  return foldWwwHostAlias(host.replace(/\.$/, ''))
}

function webProvider(host: string): RepositoryHomepage['provider'] {
  const hosted = hostedProvider(host)
  if (hosted !== 'other') {
    return hosted
  }
  if (host.endsWith('.ghe.com')) {
    return 'github'
  }
  // A provider subdomain on an independent domain can indicate self-hosting.
  // A lookalike starting with the provider's public domain is not that signal.
  const [label, domain, suffix] = host.split('.', 3)
  if (!suffix || domain === 'io' || hostedProvider(`${label}.${domain}`) !== 'other') {
    return 'other'
  }
  switch (label) {
    case 'github':
    case 'gitlab':
    case 'bitbucket':
    case 'codeberg':
      return label
    default:
      return 'other'
  }
}

function webDestination(value: string, fromClone: boolean): Destination | undefined {
  const match = WEB_URL.exec(value)
  if (!match?.[2] || UNSAFE_URL_TEXT.test(value)) {
    return undefined
  }
  if (!fromClone && (match[1]?.includes('@') || /[?#]/.test(value))) {
    return undefined
  }
  const parsed = URL.parse(value)
  const segments = pathSegments(match[2])
  if (!parsed || !validHostname(parsed.hostname) || !segments) {
    return undefined
  }

  const host = foldWebHostAlias(parsed.hostname)
  const azureCloud = host === 'dev.azure.com' || host.endsWith('.visualstudio.com')
  // Pages tenants can choose provider-like names and publish arbitrary paths.
  const pagesHost = PAGES_HOST.test(host)
  let provider = pagesHost ? 'other' : webProvider(host)
  const azurePath =
    !pagesHost && provider === 'other' && segments.length >= 3 && segments.at(-2) === '_git'
  if (host === 'ssh.dev.azure.com' || (azureCloud && !azurePath)) {
    return undefined
  }
  if (host === 'dev.azure.com' && segments.length !== 4) {
    return undefined
  }
  if (azurePath) {
    provider = 'azure'
  }
  const lastIndex = segments.length - 1
  const repository = segments[lastIndex]
  if (fromClone && !azurePath && repository?.endsWith('.git')) {
    const name = repository.slice(0, -4)
    // Removing the clone suffix can expose a dot path (including `%2e`).
    if (!pathSegments(`/${name}`)) {
      return undefined
    }
    segments[lastIndex] = name
  }

  const scmIndex = segments.length - 3
  const bitbucketContext =
    !pagesHost && provider === 'other' && segments[scmIndex - 1] === 'bitbucket'
  const bitbucketClone =
    fromClone && segments[scmIndex] === 'scm' && (provider === 'bitbucket' || bitbucketContext)
  const bitbucketWeb =
    !pagesHost &&
    (provider === 'bitbucket' || provider === 'other') &&
    segments.at(-4) === 'projects' &&
    segments.at(-2) === 'repos'
  if (bitbucketClone) {
    segments[scmIndex] = 'projects'
    segments.splice(scmIndex + 2, 0, 'repos')
  }
  if (bitbucketClone || bitbucketWeb) {
    provider = 'bitbucket'
  } else if (provider === 'github' || provider === 'codeberg' || provider === 'bitbucket') {
    if (segments.length !== 2) {
      return undefined
    }
  } else if (provider === 'gitlab') {
    if (segments.length < 2 || segments.includes('-')) {
      return undefined
    }
  }

  parsed.username = ''
  parsed.password = ''
  parsed.search = ''
  parsed.hash = ''
  parsed.pathname = `/${segments.join('/')}`
  return { url: parsed.href, provider }
}

function sshDestination(value: string): Destination | undefined {
  if (UNSAFE_URL_TEXT.test(value)) {
    return undefined
  }
  const ssh = SSH_URL.exec(value)
  const scp = ssh ? null : SCP_URL.exec(value)
  const parsed = ssh ? URL.parse(value) : null
  const path = ssh?.[1] ?? (scp?.[2] ? `/${scp[2]}` : undefined)
  const remoteHost = parsed?.hostname ?? scp?.[1]
  if (!path || !remoteHost) {
    return undefined
  }
  let host = foldWebHostAlias(remoteHost)
  if (parsed?.port && parsed.port !== '22') {
    if (
      parsed.port !== '443' ||
      (host !== 'ssh.github.com' && host !== 'altssh.gitlab.com' && host !== 'altssh.bitbucket.org')
    ) {
      return undefined
    }
  }
  if (host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com') {
    const segments = pathSegments(path)
    if (segments?.length !== 4 || segments[0] !== 'v3') {
      return undefined
    }
    return webDestination(
      `https://dev.azure.com/${segments[1]}/${segments[2]}/_git/${segments[3]}`,
      true
    )
  }
  host = normalizeGitLabRemoteHost(normalizeGitHubRemoteHost(host))
  if (host === 'altssh.bitbucket.org') {
    host = 'bitbucket.org'
  }
  if (hostedProvider(host) === 'other' && !host.endsWith('.ghe.com')) {
    return undefined
  }
  return webDestination(`https://${host}${path}`, true)
}

function selectHomepages(entries: RepositoryHomepage[]): RepositoryHomepage[] {
  if (entries.length < 2) {
    return entries
  }
  const origin = entries.find((entry) => entry.remoteName === 'origin')
  const preferred = origin ?? entries.find((entry) => entry.remoteName === 'upstream')
  if (preferred) {
    return [preferred]
  }
  entries.sort((a, b) => (a.remoteName < b.remoteName ? -1 : a.remoteName > b.remoteName ? 1 : 0))
  const seen = new Set<string>()
  return entries.filter(({ url }) => {
    const key = url
      .replace(/^(https?:\/\/)([a-z0-9.-]+)(?=[:/])/, (origin, scheme: string, host: string) => {
        const alias = foldWebHostAlias(host)
        // Only established aliases share a key; keep the selected URL and its origin intact.
        return hostedProvider(alias) !== 'other' ||
          alias === 'dev.azure.com' ||
          alias.endsWith('.visualstudio.com') ||
          alias.endsWith('.ghe.com')
          ? `${scheme}${alias}`
          : origin
      })
      .replace(/%[\da-f]{2}/gi, (escape) => {
        const char = String.fromCharCode(Number.parseInt(escape.slice(1), 16))
        return /[\w.~-]/.test(char) ? char : escape.toUpperCase()
      })
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

export function deriveRepositoryHomepages(stdout: string): RepositoryHomepage[] {
  const entries: RepositoryHomepage[] = []
  for (const { name, url } of parseGitRemoteVerboseOutput(stdout)) {
    if (!REMOTE_NAME.test(name)) {
      continue
    }
    const destination = /^https?:/i.test(url) ? webDestination(url, true) : sshDestination(url)
    if (destination) {
      entries.push({ remoteName: name, ...destination })
    }
  }
  return selectHomepages(entries)
}

export function sanitizeRepositoryHomepages(value: unknown): RepositoryHomepage[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const saved: unknown[] = value
  const entries: RepositoryHomepage[] = []
  for (const entry of saved) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('remoteName' in entry) ||
      typeof entry.remoteName !== 'string' ||
      !REMOTE_NAME.test(entry.remoteName) ||
      !('url' in entry) ||
      typeof entry.url !== 'string' ||
      !('provider' in entry) ||
      (entry.provider !== 'github' &&
        entry.provider !== 'gitlab' &&
        entry.provider !== 'bitbucket' &&
        entry.provider !== 'azure' &&
        entry.provider !== 'codeberg' &&
        entry.provider !== 'other')
    ) {
      return undefined
    }
    const destination = webDestination(entry.url, false)
    if (!destination) {
      return undefined
    }
    entries.push({ remoteName: entry.remoteName, ...destination })
  }
  return selectHomepages(entries)
}
