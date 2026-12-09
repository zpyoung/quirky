import { describe, expect, it } from 'vitest'
import { resolveExtensionDocument } from './browser-extension-surfaces'

const id = 'abcdefghijklmnopabcdefghijklmnop'

describe('extension action documents', () => {
  it('resolves Chrome leading-slash paths inside the owning extension', () => {
    expect(resolveExtensionDocument(id, '/pages/popup.html?mode=test#section')).toBe(
      `chrome-extension://${id}/pages/popup.html?mode=test#section`
    )
  })

  it.each([
    'file:///etc/hosts',
    'javascript:alert(1)',
    'https://example.com/',
    'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/popup.html',
    '//aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/popup.html',
    `chrome-extension://user@${id}/popup.html`
  ])('cannot open the out-of-origin action %s', (path) => {
    expect(resolveExtensionDocument(id, path)).toBeNull()
  })
})
