import { isIP } from 'node:net'
import type { Cookie } from 'electron'
import { parse as parseDomain } from 'tldts'

const GOOGLE_SOURCE_BOUND_COOKIE_NAMES = new Set([
  'SIDCC',
  '__Secure-1PSIDCC',
  '__Secure-3PSIDCC',
  '__Secure-STRP',
  'AEC'
])

export function normalizeCookieDomain(domain: string): string | null {
  const candidate = domain.trim().replace(/^\.+/, '')
  const isBracketedIpv6 = candidate.startsWith('[') && candidate.endsWith(']')
  if (!candidate || /[/\\@?#%]/.test(candidate) || (!isBracketedIpv6 && candidate.includes(':'))) {
    return null
  }
  try {
    const parsed = new URL(`https://${candidate}/`)
    const normalized = parsed.hostname.toLowerCase()
    if (
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash ||
      normalized.endsWith('.') ||
      normalized.includes('..')
    ) {
      return null
    }
    return normalized
  } catch {
    return null
  }
}

// Why allowPrivateDomains: the PSL's PRIVATE section is what keeps one tenant's cookies out of
// another's — without it `foo.github.io` and `bar.github.io` collapse to the same family, and a
// replace-mode import for one would clear the other. tldts defaults this off; cookie scoping needs
// it on.
const PUBLIC_SUFFIX_OPTIONS = { allowPrivateDomains: true } as const

// psl exposed a single `listed` flag; tldts splits the same question across the two list sections.
function isListedSuffix(parsed: { isIcann: boolean | null; isPrivate: boolean | null }): boolean {
  return parsed.isIcann === true || parsed.isPrivate === true
}

// Why (STA-4300): one definition of "family" for every consumer of the partition skip set — the
// planner, the per-coordinate removal filter, and the path A domain comparison. Deriving it inline
// in several places is what let the removal scope and the write set disagree (STA-4090, STA-4170).
//
// The IP test MUST run on normalizeCookieDomain's output, never the raw string: Chromium accepts
// many spellings of one address and the suffix parser mangles all of them (tldts.parse('2130706433')
// .domain is null, tldts.parse('127.1').domain is '127.1'). normalizeCookieDomain runs the value through
// `new URL()`, which canonicalises 127.1 / 2130706433 / 0x7f.1 / 010.0.0.1 / a trailing dot to a
// dotted quad first, so isIP() then recognises every one of them.
//
// Returns null when no family can be named (a bare public suffix). A helper that named `com` as a
// family would preserve an entire TLD from removal, silently turning an import into a no-op.
export function registrableFamily(domain: string): string | null {
  const host = normalizeCookieDomain(domain)
  if (!host) {
    return null
  }
  if (isIP(host)) {
    return host
  }
  // Why: isIP('[::1]') is 0 — the brackets have to come off before the check.
  if (host.startsWith('[') && host.endsWith(']') && isIP(host.slice(1, -1)) === 6) {
    return host
  }
  const parsed = parseDomain(host, PUBLIC_SUFFIX_OPTIONS)
  if (parsed.hostname === null) {
    return host
  }
  if (parsed.domain === null) {
    return isListedSuffix(parsed) ? null : host
  }
  return parsed.domain
}

export function normalizeCookieImportDomain(domain: string): string | null {
  const normalized = normalizeCookieDomain(domain)
  if (!normalized) {
    return null
  }
  const parsed = parseDomain(normalized, PUBLIC_SUFFIX_OPTIONS)
  if (parsed.hostname === null) {
    return normalized.startsWith('[') && normalized.endsWith(']') ? normalized : null
  }
  if (parsed.domain === null && isListedSuffix(parsed)) {
    return null
  }
  return normalized
}

// Why (STA-3811): registrable families whose sessions are device-bound server-side, so a
// transplanted cookie is rejected (or flagged and expired within ~1h) no matter how faithfully
// it is copied. Signing in directly inside Quirky is the only path that produces a working
// session, so an import must never write these cookies and never remove them either — the
// live session is always more valuable than anything an import could put in its place.
// Entries must be canonical lowercase ASCII (punycode) registrable domains, never subdomains or
// public suffixes: isNonTransplantableCookieDomain exempts an entry and everything under it, and
// the staged image's clear matches the same way. Adding a site is one entry here.
// youtube.com is deliberately NOT listed: YouTube accepts a transplanted session and re-issues
// its cookies via the accounts.youtube.com relay, so excluding it would silently drop imports
// users actually asked for.
const NON_TRANSPLANTABLE_DOMAINS = ['google.com'] as const

export function isNonTransplantableCookieDomain(domain: string): boolean {
  const normalized = normalizeCookieDomain(domain)
  if (!normalized) {
    return false
  }
  return NON_TRANSPLANTABLE_DOMAINS.some(
    (root) => normalized === root || normalized.endsWith(`.${root}`)
  )
}

// Why: subsumed by the domain exclusion above for google.com — kept because it is the general
// rule for rotation-only cookies and applies to any family added without a full exclusion.
export function isGoogleSourceBoundCookie(name: string, domain: string): boolean {
  if (!GOOGLE_SOURCE_BOUND_COOKIE_NAMES.has(name)) {
    return false
  }
  const normalized = normalizeCookieDomain(domain)
  return normalized === 'google.com' || normalized?.endsWith('.google.com') === true
}

function domainSuffixes(domain: string): string[] {
  const labels = domain.split('.')
  return labels.map((_, index) => labels.slice(index).join('.'))
}

function importDomainAncestors(domain: string): string[] {
  const parsed = parseDomain(domain, PUBLIC_SUFFIX_OPTIONS)
  const boundary = parsed.hostname === null ? domain : (parsed.domain ?? domain)
  const ancestors: string[] = []
  for (const suffix of domainSuffixes(domain)) {
    ancestors.push(suffix)
    if (suffix === boundary) {
      break
    }
  }
  return ancestors
}

// Why (STA-4797): one scope object, shared by every clear that precedes an import — path B's
// replacement, the native path's live-jar clear, and the staged image's delete. Each one used to
// name its own scope (or, on the native path, none at all), which is how the two import paths came
// to disagree about what an import is allowed to destroy.
export type ImportedDomainScope = {
  exact: Set<string>
  ancestors: Set<string>
  descendantRoots: Set<string>
}

export function importedDomainScope(domains: readonly string[]): ImportedDomainScope {
  const exact = new Set<string>()
  const ancestors = new Set<string>()
  const descendantRoots = new Set<string>()
  const seen = new Set<string>()
  for (const domain of domains) {
    const candidate = normalizeCookieDomain(domain)
    if (!candidate || seen.has(candidate)) {
      continue
    }
    seen.add(candidate)
    const normalized = normalizeCookieImportDomain(candidate)
    if (!normalized || exact.has(normalized)) {
      continue
    }
    exact.add(normalized)
    if (normalized.includes('.')) {
      descendantRoots.add(normalized)
    }
    for (const suffix of importDomainAncestors(normalized)) {
      ancestors.add(suffix)
    }
  }
  return { exact, ancestors, descendantRoots }
}

// Why: hostOnly is passed rather than read off a Cookie because the staged image scopes the same
// way from a raw Chromium host_key, where the leading dot is the only host-only marker there is.
export function domainIsInImportedScope(
  scope: ImportedDomainScope,
  domain: string,
  hostOnly: boolean
): boolean {
  if (scope.exact.has(domain)) {
    return true
  }
  if (!hostOnly && scope.ancestors.has(domain)) {
    return true
  }
  return domainSuffixes(domain).some((suffix) => scope.descendantRoots.has(suffix))
}

// Why: takes a normalizeCookieDomain output, never a raw cookie domain. That host already parsed
// as a URL hostname, and assigning pathname cannot throw, so this always builds — both callers
// used to carry a branch for a null that could not happen, one of them a throw that failed an
// import for a reason it could never actually hit.
export function cookieRemovalUrl(cookie: Cookie, normalizedDomain: string): string {
  const url = new URL(`${cookie.secure ? 'https' : 'http'}://${normalizedDomain}/`)
  url.pathname = cookie.path?.startsWith('/') ? cookie.path : '/'
  return url.toString()
}
