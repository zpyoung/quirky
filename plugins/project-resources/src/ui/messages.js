import catalogs from './translations.json'

export function panelMessages(tag) {
  const locale = tag.trim().toLowerCase().replaceAll('_', '-')
  const primary = locale.split('-')[0]
  const translated = Object.hasOwn(catalogs, primary) && !/^zh-(tw|hk|hant)/.test(locale)
  const catalog = translated ? catalogs[primary] : {}
  return {
    language: translated ? primary : 'en',
    t: (english, values = {}) =>
      (catalog[english] ?? english).replace(/\{(\w+)\}/g, (token, key) => values[key] ?? token)
  }
}
