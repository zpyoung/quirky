import { describe, expect, it } from 'vitest'

import { setUserAgentHeader, stripClientHints } from './browser-user-agent-request-headers'

describe('stripClientHints', () => {
  it('removes every sec-ch-ua* header regardless of case, keeps others', () => {
    const headers: Record<string, string> = {
      'sec-ch-ua': 'a',
      'Sec-CH-UA-Platform': 'b',
      'sec-ch-ua-full-version-list': 'c',
      'User-Agent': 'ua',
      Accept: 'text/html'
    }
    stripClientHints(headers)
    expect(Object.keys(headers).some((k) => k.toLowerCase().startsWith('sec-ch-ua'))).toBe(false)
    expect(headers['User-Agent']).toBe('ua')
    expect(headers.Accept).toBe('text/html')
  })
})

describe('setUserAgentHeader', () => {
  it('overwrites an existing user-agent header in place, preserving its casing', () => {
    const headers: Record<string, string> = { 'user-agent': 'old' }
    setUserAgentHeader(headers, 'new')
    expect(headers['user-agent']).toBe('new')
    expect(Object.keys(headers)).toEqual(['user-agent'])
  })

  it('adds a canonical header when none exists', () => {
    const headers: Record<string, string> = {}
    setUserAgentHeader(headers, 'new')
    expect(headers['User-Agent']).toBe('new')
  })
})
