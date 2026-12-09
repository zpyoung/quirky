import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as BrowserProcessUserAgentModule from './browser-process-user-agent'

const identityMock = vi.hoisted(() => ({
  identity: {
    mode: 'native' as 'clean' | 'native',
    userAgent: '',
    electronUserAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Electron/43.7.0 Safari/537.36'
  }
}))

vi.mock('electron', () => ({ app: { isReady: () => false, userAgentFallback: '' } }))
vi.mock('./browser-process-user-agent', async (importOriginal) => ({
  ...(await importOriginal<typeof BrowserProcessUserAgentModule>()),
  getBrowserProcessUserAgentIdentity: () => identityMock.identity
}))

const {
  chromeShapedSiteUserAgent,
  googleAuthUserAgent,
  isChromeShapedSiteUrl,
  isGoogleAuthUrl,
  teamsRequestUserAgent
} = await import('./browser-site-user-agent')

beforeEach(() => {
  identityMock.identity.mode = 'native'
})

describe('isGoogleAuthUrl', () => {
  it('matches the Google/YouTube sign-in hosts exactly', () => {
    expect(isGoogleAuthUrl('https://accounts.google.com/')).toBe(true)
    expect(isGoogleAuthUrl('https://accounts.google.com/v3/signin/identifier')).toBe(true)
    expect(isGoogleAuthUrl('https://accounts.youtube.com/signin')).toBe(true)
    expect(isGoogleAuthUrl('https://ACCOUNTS.GOOGLE.COM/')).toBe(true)
  })

  it('does not match post-auth app subdomains or lookalikes', () => {
    expect(isGoogleAuthUrl('https://myaccount.google.com/')).toBe(false)
    expect(isGoogleAuthUrl('https://mail.google.com/')).toBe(false)
    expect(isGoogleAuthUrl('https://accounts.google.com.evil.test/')).toBe(false)
    expect(isGoogleAuthUrl('https://google.com/')).toBe(false)
    expect(isGoogleAuthUrl('not a url')).toBe(false)
  })
})

describe('googleAuthUserAgent', () => {
  it("is Electron's own identity", () => {
    expect(googleAuthUserAgent()).toBe(identityMock.identity.electronUserAgent)
  })
})

describe('isChromeShapedSiteUrl', () => {
  it.each([
    'https://www.chase.com/',
    'https://secure.chase.com/web/auth',
    'https://www.coupang.com/',
    'https://www.danawa.com/',
    'https://www.ssg.com/'
  ])('matches %s', (url) => {
    expect(isChromeShapedSiteUrl(url)).toBe(true)
  })

  it('does not match lookalike hosts', () => {
    expect(isChromeShapedSiteUrl('https://notchase.com/')).toBe(false)
    expect(isChromeShapedSiteUrl('https://chase.com.evil.test/')).toBe(false)
    expect(isChromeShapedSiteUrl('not a url')).toBe(false)
  })
})

describe('chromeShapedSiteUserAgent', () => {
  it('removes the Electron token from the native identity', () => {
    expect(chromeShapedSiteUserAgent()).not.toContain('Electron/')
    expect(chromeShapedSiteUserAgent()).toContain('Chrome/150.0.0.0')
  })
})

describe('teamsRequestUserAgent', () => {
  const electronUa = identityMock.identity.electronUserAgent

  it('drops the Electron token on Teams hosts under Native', () => {
    expect(teamsRequestUserAgent('https://teams.microsoft.com/v2/', electronUa)).not.toContain(
      'Electron/'
    )
  })

  it('leaves other hosts and Cleaned mode alone', () => {
    expect(teamsRequestUserAgent('https://example.com/', electronUa)).toBe(electronUa)
    identityMock.identity.mode = 'clean'
    expect(teamsRequestUserAgent('https://teams.microsoft.com/v2/', electronUa)).toBe(electronUa)
  })
})
