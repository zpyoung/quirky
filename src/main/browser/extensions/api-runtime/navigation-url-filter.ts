export function navigationUrlFilter(
  filter: unknown,
  object: (value: unknown) => value is Record<string, unknown>
): (details: Record<string, unknown>) => boolean {
  if (filter === undefined) {
    return () => true
  }
  if (!object(filter) || !Array.isArray(filter.url)) {
    throw new TypeError('Invalid webNavigation filter')
  }
  const filters = filter.url.map((entry: unknown) => {
    if (!object(entry)) {
      throw new TypeError('Invalid webNavigation URL filter')
    }
    return Object.entries(entry).map(([key, value]): ((url: URL) => boolean) => {
      if (key === 'schemes' && Array.isArray(value)) {
        const schemes = new Set(value)
        return (url) => schemes.has(url.protocol.slice(0, -1))
      }
      if (key === 'ports' && Array.isArray(value)) {
        return (url) => {
          const port = url.port
            ? Number(url.port)
            : url.protocol === 'https:'
              ? 443
              : url.protocol === 'http:'
                ? 80
                : -1
          return value.some(
            (range: unknown) =>
              range === port ||
              (Array.isArray(range) &&
                typeof range[0] === 'number' &&
                typeof range[1] === 'number' &&
                range[0] <= port &&
                range[1] >= port)
          )
        }
      }
      if (typeof value !== 'string') {
        throw new TypeError('Invalid webNavigation URL filter')
      }
      if (key === 'urlMatches' || key === 'originAndPathMatches') {
        const regex = new RegExp(value)
        return (url) =>
          regex.test(
            key === 'urlMatches' ? url.href : `${url.protocol}//${url.host}${url.pathname}`
          )
      }
      const match = /^(host|path|query|url)(Contains|Equals|Prefix|Suffix)$/.exec(key)
      if (!match) {
        throw new TypeError('Invalid webNavigation URL filter')
      }
      const [, field, operator] = match
      return (url) => {
        const text =
          field === 'host'
            ? url.hostname
            : field === 'path'
              ? url.pathname
              : field === 'query'
                ? url.search.slice(1)
                : url.href
        switch (operator) {
          case 'Contains':
            return (field === 'host' ? `.${text}` : text).includes(value)
          case 'Equals':
            return text === value
          case 'Prefix':
            return text.startsWith(value)
          default:
            return text.endsWith(value)
        }
      }
    })
  })
  return (details) => {
    if (typeof details.url !== 'string') {
      return false
    }
    const url = new URL(details.url)
    url.hash = ''
    return filters.length === 0 || filters.some((group) => group.every((matches) => matches(url)))
  }
}
