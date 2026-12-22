import { describe, expect, it } from 'vitest'
import { OSC7_PARSER_AGREEMENT_CASES } from '../../shared/osc7-parser-agreement-cases'
import { parseFileUriPath, parseFileUriPathParts } from './osc7-file-uri'

describe('parseFileUriPath', () => {
  it('accepts host-qualified POSIX file URI authorities as plain paths', () => {
    expect(parseFileUriPath('file://remote-host/tmp/result.json')).toBe('/tmp/result.json')
  })

  it('accepts empty and localhost POSIX file URI authorities', () => {
    expect(parseFileUriPath('file:///tmp/result.json')).toBe('/tmp/result.json')
    expect(parseFileUriPath('file://localhost/tmp/result.json')).toBe('/tmp/result.json')
  })

  it('reports the authority alongside the POSIX path of a remote host', () => {
    expect(parseFileUriPathParts('file://remote-host/home/me/repo')).toEqual({
      path: '/home/me/repo',
      hostname: 'remote-host'
    })
  })
})

describe('raw folder reports', () => {
  it.each([
    ['file://host/tmp/100%', '/tmp/100%'],
    ['file://host/tmp/h#a?b', '/tmp/h#a?b'],
    ['file:///home/me/a%20b%25%23%3F', '/home/me/a b%#?']
  ])('reads %j as %j', (uri, path) => {
    expect(parseFileUriPath(uri)).toBe(path)
  })

  it('still rejects hex that is not UTF-8', () => {
    expect(parseFileUriPath('file:///tmp/%FF')).toBeNull()
  })
})

describe('OSC 7 payloads both parsers must agree on (daemon side)', () => {
  it.each(OSC7_PARSER_AGREEMENT_CASES)('%s', (_case, uri, path) => {
    expect(parseFileUriPath(uri)).toBe(path)
  })
})
