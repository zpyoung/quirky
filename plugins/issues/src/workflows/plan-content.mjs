// Immutable approval content uses the same encoding in the worker and during setup.
export function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function planContent(plan) {
  const fields = Object.entries(plan).filter(([key]) => key !== 'summary' && key !== 'hash')
  return canonicalJson(Object.fromEntries(fields))
}
