/** @vitest-environment happy-dom */
import { describe, expect, it } from 'vitest'
import { compatModeForDoctype, installHappyDomStandardsMode } from './happy-dom-standards-mode'

describe('happy-dom standards mode', () => {
  it('gives the document a standards doctype that compatMode is derived from', () => {
    expect(installHappyDomStandardsMode()).toBe(true)
    expect(document.doctype?.name).toBe('html')
    expect(document.compatMode).toBe('CSS1Compat')
    expect(installHappyDomStandardsMode()).toBe(true)
    expect(document.compatMode).toBe('CSS1Compat')
  })

  it('classifies doctypes as a browser does', () => {
    expect(compatModeForDoctype(null)).toBe('BackCompat')
    expect(compatModeForDoctype({ name: 'html', publicId: '', systemId: '' })).toBe('CSS1Compat')
    expect(
      compatModeForDoctype({
        name: 'html',
        publicId: '-//W3C//DTD HTML 4.01 Transitional//EN',
        systemId: ''
      })
    ).toBe('BackCompat')
    expect(
      compatModeForDoctype({
        name: 'html',
        publicId: '-//W3C//DTD HTML 4.01 Transitional//EN',
        systemId: 'http://www.w3.org/TR/html4/loose.dtd'
      })
    ).toBe('CSS1Compat')
  })
})
