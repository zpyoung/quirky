import translations from './translations.json'

/** Traditional Chinese has no catalog, and Simplified would be wrong for it. */
export function panelMessages(tag) {
  const locale = tag.trim().toLowerCase().replaceAll('_', '-')
  const [primary] = locale.split('-')
  const language =
    Object.hasOwn(translations, primary) && !/^zh-(tw|hk|hant)/.test(locale) ? primary : 'en'
  const messages = translations[language]
  return {
    language,
    /** The words for a code, or the code itself when a newer worker sends one this panel lacks. */
    label: (group, name) => messages[`${group}.${name}`] ?? name,
    t: (key, values = {}) =>
      messages[key].replace(/\{(\w+)\}/g, (token, name) =>
        Object.hasOwn(values, name) ? String(values[name]) : token
      )
  }
}
