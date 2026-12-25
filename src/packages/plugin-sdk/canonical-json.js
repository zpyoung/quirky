/** JSON with sorted keys, so equal values compare equal whichever producer wrote them. */
export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${Array.from(value, canonicalJson).join(',')}]`
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value)
    // a plain object from another realm, such as an iframe, has its own Object.prototype
    if (prototype === null || Object.getPrototypeOf(prototype) === null) {
      const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1))
      return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`
    }
  }
  throw new TypeError('canonical_json_unsupported_value')
}
