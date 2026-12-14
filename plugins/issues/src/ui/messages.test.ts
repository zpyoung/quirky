import { expect, it } from 'vitest'
import { panelMessages } from './messages.js'
import catalogs from './translations.json'

it('uses the client language without interpreting names as formatting instructions', () => {
  const { t } = panelMessages('FR_ca')
  expect(t('Remove {name}', { name: '$& {name} <Issues>' })).toBe('Supprimer $& {name} <Issues>')
  expect(panelMessages('zh-Hans').t('Issues')).toBe('问题')
  for (const tag of ['zh-Hant', 'zh-TW', 'zh-HK', 'unknown', '']) {
    expect(panelMessages(tag).t('Edit {id}', { id: 'ARC-42' })).toBe('Edit ARC-42')
  }
})

it('keeps all values in owner prompts and display references across languages', () => {
  const slots = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort()
  for (const catalog of Object.values(catalogs)) {
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(catalogs.es).sort())
    for (const [original, message] of Object.entries(catalog)) {
      expect(slots(message), original).toEqual(slots(original))
    }
  }
})
