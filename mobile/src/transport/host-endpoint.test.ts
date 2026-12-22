import { describe, expect, it } from 'vitest'
import {
  displayHostEndpoint,
  endpointPort,
  endpointScheme,
  normalizeHostEndpoint
} from './host-endpoint'

const NUMERIC_ALIASES = ['999.999.999.999', '010.0.0.1', '127.1', '0x7f000001']
const HOSTNAME_ERROR = 'Not a valid hostname.'
const PATH_ERROR = 'Host must not include a path or query.'

function accepted(endpoint: string) {
  return { ok: true, endpoint }
}

function rejected(error: string) {
  return { ok: false, error }
}

describe('displayHostEndpoint', () => {
  it.each([
    ['ws://192.168.1.10:6768', '192.168.1.10:6768'],
    // URL omits default scheme ports (443 for wss), so this one is non-default.
    ['wss://desk.example:8443', 'desk.example:8443'],
    ['not-a-url', 'not-a-url'],
    ['ws://[fd7a:115c:a1e0::1]:6768', '[fd7a:115c:a1e0::1]:6768'],
    ['ws://192.168.1.10:80', '192.168.1.10:80'],
    ['wss://desk.example:443', 'desk.example:443']
  ])('shows %s as %s', (endpoint, shown) => {
    expect(displayHostEndpoint(endpoint)).toBe(shown)
  })
})

describe('endpointPort', () => {
  it.each([
    ['ws://192.168.1.10:6768', '6768'],
    ['ws://192.168.1.10', undefined],
    ['ws://192.168.1.10:80', '80'],
    ['wss://desk.example:443', '443']
  ])('reads the port of %s, including a scheme default URL.port hides', (endpoint, port) => {
    expect(endpointPort(endpoint)).toBe(port)
  })
})

describe('endpointScheme', () => {
  it.each([
    ['wss://desk.example:8443', 'wss'],
    ['ws://192.168.1.10:6768', 'ws'],
    ['not-a-url', 'ws']
  ])('reads %s as %s', (endpoint, scheme) => {
    expect(endpointScheme(endpoint)).toBe(scheme)
  })
})

describe('normalizeHostEndpoint', () => {
  it.each([
    ['a full ws URL', 'ws://100.64.0.5:6768', 'ws://100.64.0.5:6768'],
    ['wss, preserving the scheme', 'wss://desk.example:8443', 'wss://desk.example:8443'],
    ['bare host:port', '192.168.1.10:6768', 'ws://192.168.1.10:6768'],
    ['a missing port, defaulted to 6768', '192.168.1.10', 'ws://192.168.1.10:6768'],
    ['surrounding whitespace', '  10.0.0.2:6768  ', 'ws://10.0.0.2:6768'],
    ['bracketed IPv6 with port', '[fd7a:115c:a1e0::1]:6768', 'ws://[fd7a:115c:a1e0::1]:6768'],
    ['a DNS name with numeric labels', 'desk123.local:6768', 'ws://desk123.local:6768'],
    ['a numeric DNS label in a URL', 'ws://123.example:6768', 'ws://123.example:6768']
  ])('accepts %s', (_name, input, endpoint) => {
    expect(normalizeHostEndpoint(input)).toEqual(accepted(endpoint))
  })

  it.each([
    ['fallbackPort when the port is omitted', 'mac-mini.local', '7777', 'ws://mac-mini.local:7777'],
    ['fallbackPort on a scheme URL', 'ws://192.168.1.10', '9000', 'ws://192.168.1.10:9000'],
    ['an explicit ws :80', 'ws://192.168.1.10:80', '6768', 'ws://192.168.1.10:80'],
    ['an explicit wss :443', 'wss://desk.example:443', '6768', 'wss://desk.example:443']
  ])('honors %s', (_name, input, fallbackPort, endpoint) => {
    expect(normalizeHostEndpoint(input, { fallbackPort })).toEqual(accepted(endpoint))
  })

  it('preserves wss when re-normalizing bare host:port via fallbackScheme', () => {
    expect(
      normalizeHostEndpoint('desk.example:8443', { fallbackScheme: 'wss', fallbackPort: '8443' })
    ).toEqual(accepted('wss://desk.example:8443'))
  })

  it.each([
    ['   ', 'Enter a host address.'],
    ['http://192.168.1.10:6768', 'Use ws:// or wss:// (or host:port).'],
    ['desk/path', HOSTNAME_ERROR],
    ['desk?route', HOSTNAME_ERROR],
    ['desk name', HOSTNAME_ERROR],
    ['ws://desk.example/path', PATH_ERROR],
    ['ws://desk.example?route=1', PATH_ERROR],
    // Path or query is reported before a numeric hostname alias is judged.
    ['ws://127.1/path', PATH_ERROR],
    ['ws://127.1?route=1', PATH_ERROR],
    ['[1::2::3]:6768', HOSTNAME_ERROR],
    ...NUMERIC_ALIASES.map((host) => [`${host}:6768`, HOSTNAME_ERROR]),
    ...NUMERIC_ALIASES.map((host) => [`ws://${host}:6768`, HOSTNAME_ERROR]),
    ['ws://127.1.:6768', HOSTNAME_ERROR],
    ['wss://127.1.:6768', HOSTNAME_ERROR],
    ['ws://%31%32%37.1:6768', HOSTNAME_ERROR],
    ['ws://@127.1:6768', 'Not a valid address.']
  ])('rejects %j', (input, error) => {
    expect(normalizeHostEndpoint(input)).toEqual(rejected(error))
  })

  it.each([
    '192.168.1.10:0',
    '192.168.1.10:99999',
    'ws://192.168.1.10:0',
    'ws://192.168.1.10:99999'
  ])('rejects the explicit invalid port in %s without falling back', (input) => {
    expect(normalizeHostEndpoint(input, { fallbackPort: '6768' })).toEqual(
      rejected('Port must be 1–65535.')
    )
  })

  it('round-trips displayed IPv6 endpoints without port corruption', () => {
    const original = 'ws://[fd7a:115c:a1e0::1]:6768'
    const displayed = displayHostEndpoint(original)
    expect(displayed).toBe('[fd7a:115c:a1e0::1]:6768')
    expect(normalizeHostEndpoint(displayed, { fallbackPort: '6768' })).toEqual(accepted(original))
  })
})
