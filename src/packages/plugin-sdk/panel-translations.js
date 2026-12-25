/** A `zh` catalog is Simplified Chinese, so a Traditional Chinese reader gets English. */
export function panelMessages(catalogs, tag) {
  const locale = tag.trim().toLowerCase().replaceAll('_', '-')
  const [primary] = locale.split('-')
  const language =
    Object.hasOwn(catalogs, primary) && !/^zh-(tw|hk|hant)/.test(locale) ? primary : 'en'
  const sources = [language, 'en']
    .filter((name) => Object.hasOwn(catalogs, name))
    .map((name) => catalogs[name])
  const textOf = (key) => sources.find((messages) => Object.hasOwn(messages, key))?.[key] ?? key
  return {
    language,
    t: (key, values = {}) =>
      textOf(key).replace(/\{(\w+)\}/g, (token, name) =>
        Object.hasOwn(values, name) ? String(values[name]) : token
      )
  }
}
