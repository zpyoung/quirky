import { panelMessages } from '@quirky/plugin-sdk/panel'
import { expect, it } from 'vitest'

const englishAsKey = {
  fr: { Issues: 'Tickets', 'Remove {name}': 'Supprimer {name}' },
  zh: { Issues: '问题', 'Remove {name}': '移除 {name}' }
}
const byMessageId = {
  en: { title: 'Evaluations', shown: '{shown} of {count}' },
  fr: { title: 'Évaluations' },
  zh: { title: '评估', shown: '{shown}/{count}' }
}

it('finds the catalog for a tag however the client writes it', () => {
  for (const tag of ['fr', 'FR_ca', ' fr-CA ']) {
    const { language, t } = panelMessages(englishAsKey, tag)
    expect([language, t('Issues')]).toEqual(['fr', 'Tickets'])
  }
  for (const tag of ['zh', 'zh-CN', 'zh-Hans']) {
    expect(panelMessages(byMessageId, tag).t('title')).toBe('评估')
  }
})

it.each(['zh-Hant', 'zh-TW', 'zh_HK', 'unknown', 'constructor', ''])(
  'reads English for %j, which has no catalog',
  (tag) => {
    const english = panelMessages(englishAsKey, tag)
    expect(english.language).toBe('en')
    expect(english.t('Remove {name}', { name: 'ARC-42' })).toBe('Remove ARC-42')
    const byId = panelMessages(byMessageId, tag)
    expect(byId.language).toBe('en')
    expect(byId.t('shown', { shown: 0, count: 25 })).toBe('0 of 25')
  }
)

it('falls back to English, then to the key, for a message that is missing', () => {
  const { t } = panelMessages(byMessageId, 'fr')
  expect(t('shown', { shown: 1, count: 2 })).toBe('1 of 2')
  expect(t('missing')).toBe('missing')
  expect(t('constructor')).toBe('constructor')
})

it('inserts values as plain text and leaves unknown slots alone', () => {
  const { t } = panelMessages(englishAsKey, 'fr')
  expect(t('Remove {name}', { name: '$& {name} <Issues>' })).toBe('Supprimer $& {name} <Issues>')
  expect(t('Remove {name}')).toBe('Supprimer {name}')
  expect(t('Open {toString}', { name: 'Guide' })).toBe('Open {toString}')
})
