import catalogs from './translations.json'

export function panelMessages(tag) {
  const locale = tag.trim().toLowerCase().replaceAll('_', '-')
  const primary = locale.split('-')[0]
  const language =
    Object.hasOwn(catalogs, primary) && !/^zh-(tw|hk|hant)/.test(locale) ? primary : 'en'
  const catalog = catalogs[language]
  function t(english, values = {}) {
    const text = catalog && Object.hasOwn(catalog, english) ? catalog[english] : english
    return text.replace(/\{(\w+)\}/g, (token, key) =>
      Object.hasOwn(values, key) ? values[key] : token
    )
  }
  return { language, t }
}
