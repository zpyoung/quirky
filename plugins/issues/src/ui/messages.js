import shell from './translations.json'
import start from './translations-start.json'
import editor from './translations-editor.json'

const catalogs = Object.fromEntries(
  Object.keys(shell).map((language) => [
    language,
    { ...shell[language], ...start[language], ...editor[language] }
  ])
)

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
