import { describe, expect, it } from 'vitest'
import {
  MercuryConnectionSchema,
  MercuryConnectParams,
  MercuryModelsParams
} from './mercury-connections'

const custom = {
  provider: 'custom',
  protocol: 'chat',
  model: 'llama3.2',
  billing: { kind: 'flat' },
  endpoint: 'http://localhost:11434/v1'
}
const confirm = { consent: true, revision: 1, shareHistory: false }

describe('Mercury connection boundaries', () => {
  it.each([
    'http://example.org/v1',
    'https://name:secret@example.org',
    'https://example.org/?key=secret',
    'file:///tmp/server',
    'https://example.org/#secret'
  ])('refuses unsafe discovery and inference at %s', (endpoint) => {
    expect(
      MercuryModelsParams.safeParse({ destination: { provider: 'custom', endpoint } }).success
    ).toBe(false)
    expect(
      MercuryConnectParams.safeParse({ ...confirm, connection: { ...custom, endpoint } }).success
    ).toBe(false)
  })

  it('keeps endpoint identity stable across trailing slashes without losing a proxy path', () => {
    expect(
      MercuryModelsParams.parse({
        destination: { provider: 'cliproxyapi', endpoint: 'https://proxy.example/team/v1/' }
      }).destination.endpoint
    ).toBe('https://proxy.example/team/v1')
  })

  it('refuses a named account at a substituted endpoint and a caller-declared pricing exemption', () => {
    const { endpoint, ...base } = custom
    expect(
      MercuryModelsParams.safeParse({
        destination: { provider: 'openai-codex', accountId: 'host', endpoint }
      }).success
    ).toBe(false)
    expect(
      MercuryConnectParams.safeParse({ ...confirm, connection: { ...base, provider: 'openai' } })
        .success
    ).toBe(false)
    expect(
      MercuryConnectParams.safeParse({
        ...confirm,
        connection: { ...base, provider: 'openai-codex', accountId: 'host' }
      }).success
    ).toBe(false)
  })

  it('moves a saved OpenAI Chat connection to Responses and still refuses a foreign protocol', () => {
    const openai = { provider: 'openai', model: 'gpt-5', billing: { kind: 'token' } }
    expect(MercuryConnectionSchema.parse({ ...openai, protocol: 'chat' })).toEqual({
      ...openai,
      protocol: 'responses'
    })
    expect(MercuryConnectionSchema.safeParse({ ...openai, protocol: 'messages' }).success).toBe(
      false
    )
    expect(MercuryConnectionSchema.parse(custom).protocol).toBe('chat')
  })
})
