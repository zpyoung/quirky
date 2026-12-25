export const DIGEST = /^[0-9a-f]{64}$/
export const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// No whitespace or slash, so a command, log line or path can't travel as a reason or reference.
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

export function nullable(valid) {
  return (value) => value === null || valid(value)
}

/** A closed record, so an unknown field makes the whole value unreadable. */
export function record(required, optional = {}) {
  const names = Object.keys(required)
  return (value) =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    names.every((name) => Object.hasOwn(value, name) && required[name](value[name])) &&
    Object.keys(value).every(
      (name) =>
        Object.hasOwn(required, name) ||
        (Object.hasOwn(optional, name) && optional[name](value[name]))
    )
}
