import translations from './translations.json'
import outcomes from './translations-outcomes.json'
import verification from './translations-verification.json'

/** Traditional Chinese has no catalog, and Simplified would be wrong for it. */
export function panelMessages(tag) {
  const locale = tag.trim().toLowerCase().replaceAll('_', '-')
  const [primary] = locale.split('-')
  const language =
    Object.hasOwn(translations, primary) && !/^zh-(tw|hk|hant)/.test(locale) ? primary : 'en'
  const messages = { ...translations[language], ...outcomes[language], ...verification[language] }
  return {
    language,
    has: (key) => Object.hasOwn(messages, key),
    t: (key, values = {}) =>
      messages[key].replace(/\{(\w+)\}/g, (token, name) =>
        Object.hasOwn(values, name) ? String(values[name]) : token
      )
  }
}
