import { panelMessages } from '../messages.js'

/** The panel's catalog, resolvable without a DOM so the pure models can be tested. */
export const { t, language } = panelMessages(
  typeof document === 'undefined' ? 'en' : document.documentElement.lang || navigator.language
)
