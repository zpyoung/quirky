import { expect, it } from 'vitest'
import { panelMessages } from './messages.js'
import editor from './translations-editor.json'
import start from './translations-start.json'
import shell from './translations.json'

it('uses the client language without interpreting names as formatting instructions', () => {
  const { t } = panelMessages('FR_ca')
  expect(t('Remove {name}', { name: '$& {name} <Issues>' })).toBe('Supprimer $& {name} <Issues>')
  expect(panelMessages('zh-Hans').t('Issues')).toBe('问题')
  for (const tag of ['zh-Hant', 'zh-TW', 'zh-HK', 'unknown', '']) {
    expect(panelMessages(tag).t('Edit {id}', { id: 'ARC-42' })).toBe('Edit ARC-42')
  }
})

it.each(Object.entries({ shell, start, editor }))(
  'translates every %s string in every language and keeps its values',
  (_, catalogs) => {
    const slots = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort()
    const reference: object = catalogs.es
    expect(Object.keys(catalogs).sort()).toEqual(['es', 'fr', 'ja', 'ko', 'zh'])
    for (const catalog of Object.values(catalogs)) {
      expect(Object.keys(catalog).sort()).toEqual(Object.keys(reference).sort())
      for (const [original, message] of Object.entries(catalog)) {
        expect(slots(String(message)), original).toEqual(slots(original))
      }
    }
  }
)
