import { expect, it } from 'vitest'
import { translateForMobileLocale } from './mobile-i18n'
import { mobileLanguageCatalog } from './mobile-language-catalog'

const CHIP_KEYS = [
  'mobile.markdown.chip.issue',
  'mobile.markdown.chip.pr',
  'mobile.markdown.chip.commit',
  'mobile.markdown.chip.path'
]

it("names a chip's target to screen readers in every catalog language, with the chip's text", () => {
  for (const [locale, catalog] of Object.entries(mobileLanguageCatalog)) {
    for (const key of CHIP_KEYS) {
      expect(catalog, `${locale} ${key}`).toHaveProperty([key], expect.stringContaining('{{text}}'))
    }
  }
  expect(
    translateForMobileLocale('es', 'mobile.markdown.chip.path', 'Open file {{text}}', {
      text: 'logic.md'
    })
  ).toBe('Abrir archivo logic.md')
})
