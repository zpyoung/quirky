import { describe, expect, it } from 'vitest'
import { generationDirectoryPath } from './generation-cache-uri'

describe('generationDirectoryPath', () => {
  it('hands the native view the absolute path both loaders demand', () => {
    // Both refuse anything without a leading slash, and the store speaks file:// uris.
    expect(
      generationDirectoryPath('file:///var/mobile/Caches/mobile-web/abc/generations/def')
    ).toBe('/var/mobile/Caches/mobile-web/abc/generations/def')
    expect(generationDirectoryPath('file:///data/user/0/com.zpyoung.quirky.mobile/cache/mw')).toBe(
      '/data/user/0/com.zpyoung.quirky.mobile/cache/mw'
    )
  })

  it('decodes what a uri escaped and a path spells literally', () => {
    expect(generationDirectoryPath('file:///var/Quirky%20Mobile/mobile-web')).toBe(
      '/var/Quirky Mobile/mobile-web'
    )
  })

  it('leaves a value that is already a path alone, so nobody can decode one twice', () => {
    expect(generationDirectoryPath('/var/mobile/Caches/100%25')).toBe('/var/mobile/Caches/100%25')
  })
})
