export const DIGEST = /^[0-9a-f]{64}$/
export const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// No whitespace, so a command or log line can't travel as a reason or reference.
export const TOKEN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/

export function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value)
}

export function isName(value) {
  // oxlint-disable-next-line no-control-regex -- names must not carry control characters
  return typeof value === 'string' && value.length <= 4096 && /^[^\x00-\x1f\x7f]+$/.test(value)
}

export function hasExactKeys(value, keys) {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}
