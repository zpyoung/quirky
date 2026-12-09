// Chromium's base::MatchPattern uses the earliest matching segment after a wildcard. `?` is
// optional and counts a code point, not a UTF-16 unit. No backtracking regexp on caller input.
export function matchesChromiumPattern(text: string, pattern: string): boolean {
  const step = (value: string, index: number) => ((value.codePointAt(index) ?? 0) > 0xffff ? 2 : 1)
  let p = 0
  let t = 0
  do {
    let distance = 0
    while (pattern[p] === '*' || pattern[p] === '?') {
      distance = distance < 0 || pattern[p] === '*' ? -1 : distance + 1
      p++
    }
    const startPattern = p
    let startText = t
    let escaped = false
    for (;;) {
      if (p === pattern.length) {
        if (t === text.length) {
          return true
        }
      } else {
        const char = pattern[p]
        if (!escaped && (char === '*' || char === '?')) {
          break
        }
        if (!escaped && char === '\\') {
          escaped = true
          p++
          continue
        }
        if (t === text.length) {
          return false
        }
        if (pattern.codePointAt(p) === text.codePointAt(t)) {
          const length = step(text, t)
          p += length
          t += length
          escaped = false
          continue
        }
      }
      if (distance === 0) {
        return false
      }
      distance--
      p = startPattern
      startText += step(text, startText)
      t = startText
      escaped = false
    }
  } while (p < pattern.length)
  return true
}

// URLPattern::MatchesPath escapes these before delegating to base::MatchPattern.
export function chromiumUrlPathPattern(path: string): string {
  return path.replace(/[?\\]/g, '\\$&')
}

const DEFAULT_PORTS: Readonly<Record<string, string | undefined>> = {
  'http:': '80',
  'https:': '443',
  'ws:': '80',
  'wss:': '443',
  'ftp:': '21'
}
const PATTERN =
  /^(\*|https?|wss?|ftp|file):\/\/(\*|(?:\*\.)?[^/*:@\s?#\\]+|\[[\da-f:.]+\])?(?::(\d{1,5}|\*))?(\/.*)$/i

export type ExtensionUrlMatch = (url: URL) => boolean

export function compileExtensionUrlPattern(
  raw: string,
  kind: 'host' | 'query'
): ExtensionUrlMatch | null {
  if (raw === '<all_urls>') {
    return isBrowserNetworkUrl
  }
  const match = PATTERN.exec(raw)
  if (!match || !match[1] || match[1] !== match[1].toLowerCase()) {
    return null
  }
  const [, scheme, name, port = '*', path] = match
  if (scheme === 'file') {
    // All extension loads disable local file access, even with tabs or <all_urls>.
    return () => false
  }
  if (!name || (port !== '*' && (scheme === '*' || Number(port) > 65_535))) {
    return null
  }
  const subdomains = name.startsWith('*.')
  let host = name
  if (host !== '*') {
    try {
      host = new URL(`http://${subdomains ? name.slice(2) : name}/`).hostname.replace(/\.+$/, '')
      if (!host) {
        return null
      }
    } catch {
      return null
    }
  }
  const pathnameOnly = path.endsWith('/*') ? path.slice(0, -2) : undefined
  const wildcard = chromiumUrlPathPattern(path)
  return (target) => {
    const protocol = target.protocol
    if (
      scheme === '*' ? protocol !== 'http:' && protocol !== 'https:' : `${scheme}:` !== protocol
    ) {
      return false
    }
    if (port !== '*' && (target.port || DEFAULT_PORTS[protocol]) !== port) {
      return false
    }
    const hostname = target.hostname.replace(/\.+$/, '')
    if (host !== '*' && hostname !== host && !(subdomains && hostname.endsWith(`.${host}`))) {
      return false
    }
    if (kind === 'host') {
      // As in Chrome, a required host permission is origin-wide even when it names a path.
      return true
    }
    const targetPath = target.pathname + target.search
    return targetPath === pathnameOnly || matchesChromiumPattern(targetPath, wildcard)
  }
}

export function isBrowserNetworkUrl(url: URL): boolean {
  return Object.hasOwn(DEFAULT_PORTS, url.protocol)
}
