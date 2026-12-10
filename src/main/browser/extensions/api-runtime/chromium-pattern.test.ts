import { expect, it } from 'vitest'
import { compileExtensionUrlPattern, matchesChromiumPattern } from './chromium-pattern'

it.each([
  ['http://localhost:3000/*', 'http://localhost:3000/page', true],
  ['http://localhost:3000/*', 'http://localhost:30000/page', false],
  ['https://example.com:443/*', 'https://example.com/', true],
  ['https://example.com:8443/*', 'https://example.com/', false],
  ['*://localhost:*/*', 'http://localhost:5173/', true],
  ['*://localhost:*/*', 'ws://localhost:5173/', false],
  ['http://[::1]:8080/*', 'http://[::1]:8080/', true],
  ['https://*.example.com/catalog/*', 'https://example.com/catalog', true],
  ['https://*.example.com/catalog/*', 'https://a.example.com/catalog?filter=1', false],
  ['https://*.example.com/catalog/*', 'https://a.example.com/catalog/item?filter=1#fragment', true],
  ['https://*.example.com/*', 'https://badexample.com/catalog', false],
  ['https://example.com/items?*', 'https://example.com/items?filter=1', true],
  ['https://example.com/items?*', 'https://example.com/items/filter=1', false],
  ['<all_urls>', 'file:///private/Settings', false],
  ['file:///*', 'file:///private/Settings', false]
])('matches %s against %s: %s', (pattern, url, expected) => {
  expect(compileExtensionUrlPattern(pattern, 'query')?.(new URL(url))).toBe(expected)
})

it.each([
  '*://localhost:3000/*',
  'http://localhost:abc/*',
  'http://localhost:/*',
  'http://localhost:65536/*'
])('rejects invalid pattern %s', (pattern) => {
  expect(compileExtensionUrlPattern(pattern, 'query')).toBeNull()
})

it('matches optional code points, literal wildcards and a trailing escape like Chromium', () => {
  expect(matchesChromiumPattern('Inbox ()', 'Inbox (?)')).toBe(true)
  expect(matchesChromiumPattern('Inbox (📨)', 'Inbox (?)')).toBe(true)
  expect(matchesChromiumPattern('Inbox (12)', 'Inbox (?)')).toBe(false)
  expect(matchesChromiumPattern('12*3?', '12\\*3\\?')).toBe(true)
  expect(matchesChromiumPattern('aa', '*\\a\\')).toBe(true)
  expect(matchesChromiumPattern('ab', '*\\a\\')).toBe(false)
})
