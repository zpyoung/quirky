/** @vitest-environment happy-dom */
import katex from 'katex'
import { describe, expect, it } from 'vitest'
import { compatModeForDoctype, installHappyDomStandardsMode } from './happy-dom-standards-mode'

describe('happy-dom standards mode', () => {
  it('gives the document a standards doctype so KaTeX can render into it', () => {
    expect(installHappyDomStandardsMode()).toBe(true)
    expect(document.doctype?.name).toBe('html')
    expect(document.doctype?.publicId).toBe('')
    expect(document.doctype?.systemId).toBe('')
    expect(installHappyDomStandardsMode()).toBe(true)
    expect(Array.from(document.childNodes).filter((node) => node.nodeType === 10)).toHaveLength(1)

    const host = document.createElement('div')
    document.body.append(host)
    katex.render('x^2', host)
    expect(host.querySelector('.katex')).not.toBeNull()
    expect(host.textContent).toContain('x')
    host.remove()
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
