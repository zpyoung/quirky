const MAX_NESTED_ADDRESSES = 3

const CREDENTIAL_VALUES = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bgl(?:pat|dt|rt|ptt|cbt)-[A-Za-z0-9_-]{16,}/,
  // An uppercase letter and a digit tell a key apart from a page name such as sk-learn-guide.
  /\bsk-(?=[A-Za-z_-]*\d)(?=[a-z0-9_-]*[A-Z])[A-Za-z0-9_-]{20,}/,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/,
  /\blin_(?:api|oauth)_[A-Za-z0-9]{16,}/,
  /\bA(?:KIA|SIA)[0-9A-Z]{16}\b/,
  /\bAIza[A-Za-z0-9_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i,
  /\/\/[^\s/?#@]*:[^\s/?#@]+@/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/
]

// These addresses are the secret: anyone holding one can post or act as its owner.
const CREDENTIAL_ROUTES = [
  /^https?:\/\/hooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\//i,
  /^https?:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\//i,
  /^https?:\/\/[^/]+\.webhook\.office\.com\//i,
  /^https?:\/\/api\.telegram\.org\/(?:file\/)?bot\d+:/i,
  /;(?:jsessionid|phpsessid|sid)=/i
]

const CREDENTIAL_NAMES = new Set([
  'auth',
  'authkey',
  'authorization',
  'bearer',
  'jwt',
  'keypairid',
  'otp',
  'passwd',
  'phpsessid',
  'privatekey',
  'pwd',
  'sas',
  'sessionid',
  'jsessionid',
  'sig',
  'xamzcredential'
])
const CREDENTIAL_NAME_ENDINGS = [
  'accesskey',
  'accesskeyid',
  'apikey',
  'credential',
  'credentials',
  'password',
  'secret',
  'signature',
  'token'
]
const PAGE_TOKEN_NAME = /(?:page|next|previous|prev|continuation|cursor|sync)token$/

function namesCredential(name: string): boolean {
  const compact = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  return (
    CREDENTIAL_NAMES.has(compact) ||
    (CREDENTIAL_NAME_ENDINGS.some((ending) => compact.endsWith(ending)) &&
      !PAGE_TOKEN_NAME.test(compact))
  )
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** Matches known credential formats, so ordinary words such as "token" stay allowed. */
export function holdsCredential(text: string): boolean {
  return [text, decoded(text)].some((value) =>
    CREDENTIAL_VALUES.some((pattern) => pattern.test(value))
  )
}

function parametersOf(url: URL): [string, string][] {
  const fragment = url.hash.slice(1)
  const route = fragment.indexOf('?')
  return [
    ...url.searchParams,
    ...new URLSearchParams(fragment),
    ...(route === -1 ? [] : new URLSearchParams(fragment.slice(route + 1)))
  ]
}

export function addressHoldsCredential(url: URL, depth = 0): boolean {
  if (
    url.username ||
    url.password ||
    holdsCredential(url.href) ||
    CREDENTIAL_ROUTES.some((route) => route.test(decoded(url.href)))
  ) {
    return true
  }
  const parameters = parametersOf(url).filter(([, value]) => value !== '')
  const names = new Set(parameters.map(([name]) => name.toLowerCase()))
  // An OAuth callback carries a code that can be exchanged for a session.
  if (names.has('code') && names.has('state')) {
    return true
  }
  return parameters.some(([name, value]) => {
    if (namesCredential(name)) {
      return true
    }
    // A redirect target is often a path on the same site, such as /callback?token=...
    if (!/^https?:|[?#]/i.test(value) || !URL.canParse(value, url)) {
      return false
    }
    return depth === MAX_NESTED_ADDRESSES || addressHoldsCredential(new URL(value, url), depth + 1)
  })
}
