// Quoted paths can hold spaces. Any other path ends at whitespace, so the text around it stays.
const HOST_PATHS = [
  /(["'`])(?:file:\/\/|~)?\/[\w.-]+\/(?:(?!\1)[^\r\n]){0,1024}\1/g,
  /(?:\bfile:\/\/|(?<![\p{L}\p{N}_./%-])~?)\/[\w.-]+\/(?:\\ |[^\s"'`<>)\]])*/gu
]

export function withoutHostPaths(text) {
  return HOST_PATHS.reduce((shown, path) => shown.replace(path, '[redacted-path]'), text)
}

export function forPairedDevice(value) {
  if (typeof value === 'string') {
    return withoutHostPaths(value)
  }
  if (Array.isArray(value)) {
    return value.map(forPairedDevice)
  }
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, forPairedDevice(child)])
      )
    : value
}
