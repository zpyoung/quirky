import { describe, expect, it } from 'vitest'
import { isTooBroadToPreTrust } from './home-or-filesystem-root'

describe('isTooBroadToPreTrust', () => {
  it.each([['/'], ['//']])('treats %s as a filesystem root', (folderPath) => {
    expect(isTooBroadToPreTrust(folderPath, [])).toBe(true)
  })

  it('matches a home however its doubled or trailing slashes are spelled', () => {
    expect(isTooBroadToPreTrust('/home/u/', ['/home/u'])).toBe(true)
    expect(isTooBroadToPreTrust('/Users//alice', [null, '/Users/alice/'])).toBe(true)
  })

  it('refuses a folder above a home, which would cover the home too', () => {
    expect(isTooBroadToPreTrust('/home', ['/home/u'])).toBe(true)
    expect(isTooBroadToPreTrust('/Users/', [null, '/Users/alice'])).toBe(true)
  })

  it('leaves folders inside a home, and other folders, alone', () => {
    expect(isTooBroadToPreTrust('/home/u/repo', ['/home/u'])).toBe(false)
    expect(isTooBroadToPreTrust('/home/u2', ['/home/u'])).toBe(false)
    expect(isTooBroadToPreTrust('/srv/wt', [null, undefined])).toBe(false)
  })
})
