/**
 * Turns live protocol traffic into golden fixtures that are safe to publish: no tokens, tickets,
 * absolute disposable paths, wall-clock values or random identifiers, while keeping every key and
 * value type so method shapes stay comparable across runs.
 */
const SECRET_KEYS =
  /^(token|ticket|api_key|apiKey|authorization|secret|password|refresh_token|access_token|session_token)$/i
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const ISO_TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})\b/g
const LONG_HEX = /\b[0-9a-f]{24,}\b/gi
const TMP_ROOT = /\/private\/tmp\/mq-[A-Za-z0-9._-]+/g
const TMP_ALIAS = /\/tmp\/mq-[A-Za-z0-9._-]+/g
const RUNNER_HOME = /\/Users\/runner\b[^\s"']*/g
const PORT_URL = /(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}/g
const EPOCH_MS = /^1[6-9]\d{11}$/
const EPOCH_S = /^1[6-9]\d{8}$/

export function sanitizeString(s, ids) {
  return s
    .replace(TMP_ROOT, '<DISPOSABLE_ROOT>')
    .replace(TMP_ALIAS, '<DISPOSABLE_ROOT>')
    .replace(RUNNER_HOME, '<RUNNER_HOME>')
    .replace(PORT_URL, '$1:<PORT>')
    .replace(ISO_TIME, '<TIME>')
    .replace(UUID, (m) => ids.label(m, 'uuid'))
    .replace(LONG_HEX, (m) => ids.label(m, 'hex'))
}

export class IdLabels {
  constructor() {
    this.map = new Map()
    this.counts = new Map()
  }
  label(value, kind) {
    const key = value.toLowerCase()
    if (!this.map.has(key)) {
      const n = (this.counts.get(kind) ?? 0) + 1
      this.counts.set(kind, n)
      this.map.set(key, `<${kind}-${n}>`)
    }
    return this.map.get(key)
  }
}

export function sanitize(value, ids = new IdLabels(), key = '', maskNumbers = true) {
  if (value === null || value === undefined) {
    return value
  }
  if (typeof value === 'string') {
    if (SECRET_KEYS.test(key)) {
      return '<REDACTED>'
    }
    if (key.toLowerCase().includes('ticket') || key.toLowerCase().endsWith('token')) {
      return '<REDACTED>'
    }
    return sanitizeString(value, ids)
  }
  if (typeof value === 'number') {
    if (!maskNumbers) {
      return value
    }
    const k = key.toLowerCase()
    if (
      /(_at|_ms|time|timestamp|deadline|expires|started|finished|created|updated|uptime|pid|port|elapsed)/.test(
        k
      )
    ) {
      return `<${typeof value}>`
    }
    if (EPOCH_MS.test(String(value)) || EPOCH_S.test(String(value))) {
      return '<epoch>'
    }
    return value
  }
  if (Array.isArray(value)) {
    return value.map((v) => sanitize(v, ids, key, maskNumbers))
  }
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitize(v, ids, k, maskNumbers)
    }
    return out
  }
  return value
}

/** Sanitizes a measurement document: identifiers and paths are scrubbed, numbers kept. */
export function sanitizeResults(value, ids) {
  return sanitize(value, ids, '', false)
}

/** Structural shape of a value: keys and JSON types only, for comparing method contracts. */
export function shapeOf(value, depth = 0) {
  if (value === null) {
    return 'null'
  }
  if (Array.isArray(value)) {
    if (depth > 6 || value.length === 0) {
      return ['array']
    }
    return [shapeOf(value[0], depth + 1)]
  }
  if (typeof value === 'object') {
    if (depth > 6) {
      return 'object'
    }
    const out = {}
    for (const k of Object.keys(value).sort()) {
      out[k] = shapeOf(value[k], depth + 1)
    }
    return out
  }
  return typeof value
}

/** Refuses to publish anything that still looks like a credential or an unsanitized private path. */
export function assertPublishable(text, secrets = []) {
  const problems = []
  for (const s of secrets) {
    if (s && s.length >= 8 && text.includes(s)) {
      problems.push('contains a live secret value')
    }
  }
  if (/\/Users\/(?!runner\b)[a-z]/i.test(text)) {
    problems.push('contains a non-runner user home path')
  }
  if (/Bearer\s+[A-Za-z0-9._~+/-]{16,}/.test(text)) {
    problems.push('contains a bearer credential')
  }
  if (/sk-[A-Za-z0-9]{20,}/.test(text)) {
    problems.push('contains an API-key-shaped value')
  }
  return problems
}
