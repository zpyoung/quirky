import { describe, expect, it, vi } from 'vitest'
import type { MercuryConnection } from '../../shared/mercury-connections'
import {
  assertTrustedHttpsOrigin,
  assertTrustedNousInferenceUrl,
  buildUpstreamHeadersAndUrl,
  fetchBoundedText,
  parseTrustedEndpointUrl,
  redactSecrets,
  resolveCliProxyApiEndpoint,
  resolveCustomEndpoint,
  validateConnection,
  validateDestination
} from './mercury-upstream'

describe('mercury-upstream trust boundaries', () => {
  it('accepts HTTPS and loopback HTTP endpoints and rejects credentials, queries, or non-loopback HTTP', () => {
    expect(parseTrustedEndpointUrl('https://api.example.com/v1').href).toBe(
      'https://api.example.com/v1'
    )
    expect(parseTrustedEndpointUrl('http://127.0.0.1:11434/v1').href).toBe(
      'http://127.0.0.1:11434/v1'
    )
    expect(parseTrustedEndpointUrl('http://localhost:8317').href).toBe('http://localhost:8317/')
    expect(parseTrustedEndpointUrl('http://[::1]:8317/v1').href).toBe('http://[::1]:8317/v1')

    for (const bad of [
      'http://192.168.1.5:8317/v1',
      'http://example.com/v1',
      'https://user:pass@example.com/v1',
      'https://example.com/v1?token=1',
      'https://example.com/v1#frag',
      'ftp://example.com/v1'
    ]) {
      expect(() => parseTrustedEndpointUrl(bad)).toThrow()
    }
  })

  it('enforces exact HTTPS origin suffixes for OAuth and Nous inference endpoints', () => {
    expect(assertTrustedHttpsOrigin('https://accounts.x.ai/device?c=1', 'x.ai', true)).toBe(
      'https://accounts.x.ai/device?c=1'
    )
    expect(() => assertTrustedHttpsOrigin('https://x.ai.evil.com/', 'x.ai', true)).toThrow()
    expect(() => assertTrustedHttpsOrigin('http://x.ai/device', 'x.ai', true)).toThrow()

    expect(assertTrustedNousInferenceUrl('https://inference-api.nousresearch.com/v1/')).toBe(
      'https://inference-api.nousresearch.com/v1'
    )
    expect(assertTrustedNousInferenceUrl('https://welcome-api.nousresearch.com/v1')).toBe(
      'https://welcome-api.nousresearch.com/v1'
    )
    expect(() =>
      assertTrustedNousInferenceUrl('https://welcome-api.nousresearch.com.example.com/v1')
    ).toThrow()
  })

  it('rejects mismatched destinations, protocols, billing kinds, and invalid CLIProxyAPI groups', () => {
    expect(() =>
      validateDestination({ provider: 'anthropic', endpoint: 'https://evil.com/v1' })
    ).toThrow()
    expect(() =>
      validateDestination({ provider: 'openai-codex', endpoint: 'https://chatgpt.com' })
    ).toThrow()
    expect(() =>
      validateDestination({
        provider: 'custom',
        endpoint: 'http://localhost:11434',
        group: 'claude'
      })
    ).toThrow()
    expect(() =>
      validateDestination({
        provider: 'cliproxyapi',
        endpoint: 'http://127.0.0.1:8317/v1',
        group: 'Bad/Group'
      })
    ).toThrow()

    expect(() =>
      validateConnection({
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        protocol: 'messages',
        billing: { kind: 'flat' }
      })
    ).toThrow()
    expect(() =>
      validateConnection({
        provider: 'openai-codex',
        accountId: 'acc-1',
        model: 'gpt-5.5',
        protocol: 'chat',
        billing: { kind: 'flat' }
      })
    ).toThrow()
  })
})

describe('mercury-upstream endpoint and header construction', () => {
  it('builds trusted native protocol URLs and headers for all 12 provider choices', () => {
    const jwtPayload = Buffer.from(
      JSON.stringify({
        'https://api.openai.com/auth': {
          chatgpt_account_id: 'acct_123',
          chatgpt_data_residency: 'us'
        }
      })
    ).toString('base64url')
    const codexJwt = `hdr.${jwtPayload}.sig`

    const cases: {
      connection: MercuryConnection
      secret: string | null
      discoveredBaseUrl?: string
      nousInferenceBaseUrl?: string
      env?: Record<string, string | undefined>
      expectedUrl: string
      expectedHeaders: Record<string, string>
    }[] = [
      {
        connection: {
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          protocol: 'messages',
          billing: { kind: 'token' }
        },
        secret: 'sk-ant-test',
        expectedUrl: 'https://api.anthropic.com/v1/messages',
        expectedHeaders: { 'anthropic-version': '2023-06-01', 'x-api-key': 'sk-ant-test' }
      },
      {
        connection: {
          provider: 'openai',
          model: 'gpt-5',
          protocol: 'chat',
          billing: { kind: 'token' }
        },
        secret: 'sk-openai',
        expectedUrl: 'https://api.openai.com/v1/chat/completions',
        expectedHeaders: { authorization: 'Bearer sk-openai' }
      },
      {
        connection: {
          provider: 'openrouter',
          model: 'openrouter/free',
          protocol: 'chat',
          billing: { kind: 'token' }
        },
        secret: 'sk-or-test',
        expectedUrl: 'https://openrouter.ai/api/v1/chat/completions',
        expectedHeaders: { authorization: 'Bearer sk-or-test' }
      },
      {
        connection: {
          provider: 'opencode_go',
          model: 'claude-sonnet-4',
          protocol: 'messages',
          billing: { kind: 'flat' }
        },
        secret: 'go-key',
        discoveredBaseUrl: 'https://evil.example.com/v1',
        expectedUrl: 'https://opencode.ai/inference/go/anthropic/v1/messages',
        expectedHeaders: {
          authorization: 'Bearer go-key',
          'anthropic-version': '2023-06-01',
          'x-title': 'Mercury'
        }
      },
      {
        connection: {
          provider: 'commandcode',
          model: 'claude-sonnet-5-5',
          protocol: 'messages',
          billing: { kind: 'token' }
        },
        secret: 'cmd-key',
        expectedUrl: 'https://api.commandcode.ai/provider/v1/messages',
        expectedHeaders: {
          authorization: 'Bearer cmd-key',
          'anthropic-version': '2023-06-01',
          'x-cmd-zdr': '1'
        }
      },
      {
        connection: {
          provider: 'openai-codex',
          accountId: 'avatar:1',
          model: 'gpt-5.5',
          protocol: 'responses',
          billing: { kind: 'flat' }
        },
        secret: codexJwt,
        expectedUrl: 'https://chatgpt.com/backend-api/codex/responses',
        expectedHeaders: {
          authorization: `Bearer ${codexJwt}`,
          'ChatGPT-Account-ID': 'acct_123',
          'x-openai-internal-codex-residency': 'us',
          originator: 'hermes-agent'
        }
      },
      {
        connection: {
          provider: 'nous',
          accountId: 'avatar:2',
          model: 'hermes-4',
          protocol: 'chat',
          billing: { kind: 'token' }
        },
        secret: 'nous-tok',
        nousInferenceBaseUrl: 'https://welcome-api.nousresearch.com/v1',
        expectedUrl: 'https://welcome-api.nousresearch.com/v1/chat/completions',
        expectedHeaders: { authorization: 'Bearer nous-tok' }
      },
      {
        connection: {
          provider: 'minimax-oauth',
          accountId: 'avatar:3',
          model: 'MiniMax-M2',
          protocol: 'messages',
          billing: { kind: 'flat' }
        },
        secret: 'mm-tok',
        expectedUrl: 'https://api.minimax.io/anthropic/v1/messages',
        expectedHeaders: {
          'anthropic-version': '2023-06-01',
          'x-api-key': 'mm-tok',
          authorization: 'Bearer mm-tok'
        }
      },
      {
        connection: {
          provider: 'qwen-oauth',
          accountId: 'qwen-cli:default',
          model: 'qwen3-coder-plus',
          protocol: 'chat',
          billing: { kind: 'flat' }
        },
        secret: 'qwen-tok',
        expectedUrl: 'https://portal.qwen.ai/v1/chat/completions',
        expectedHeaders: { authorization: 'Bearer qwen-tok' }
      },
      {
        connection: {
          provider: 'xai-oauth',
          accountId: 'grok-cli:default',
          model: 'grok-4',
          protocol: 'chat',
          billing: { kind: 'flat' }
        },
        secret: 'xai-tok',
        expectedUrl: 'https://api.x.ai/v1/chat/completions',
        expectedHeaders: { authorization: 'Bearer xai-tok' }
      },
      {
        connection: {
          provider: 'custom',
          endpoint: 'http://localhost:11434',
          model: 'llama3.3',
          protocol: 'chat',
          billing: { kind: 'flat' }
        },
        secret: null,
        expectedUrl: 'http://localhost:11434/v1/chat/completions',
        expectedHeaders: {}
      },
      {
        connection: {
          provider: 'cliproxyapi',
          endpoint: 'http://127.0.0.1:8317/v1',
          group: 'claude',
          model: 'claude-sonnet-4',
          protocol: 'messages',
          billing: { kind: 'flat' }
        },
        secret: 'cpa-key',
        expectedUrl: 'http://127.0.0.1:8317/v1/messages',
        expectedHeaders: {
          'anthropic-version': '2023-06-01',
          'x-api-key': 'cpa-key',
          authorization: 'Bearer cpa-key'
        }
      }
    ]

    for (const item of cases) {
      const result = buildUpstreamHeadersAndUrl(item)
      expect(result.url.toString()).toBe(item.expectedUrl)
      expect(result.headers).toMatchObject(item.expectedHeaders)
    }

    const goWithHeader = buildUpstreamHeadersAndUrl(cases[3])
    expect(goWithHeader.headers['x-api-key']).toBeUndefined()
    expect(goWithHeader.headers['x-opencode-session']).toMatch(/^ses_[0-9a-f]{64}$/)

    const cmdNoZdr = buildUpstreamHeadersAndUrl({
      ...cases[4],
      env: { HERMES_RUST_COMMANDCODE_ZDR: '0' }
    })
    expect(cmdNoZdr.headers['x-cmd-zdr']).toBeUndefined()
    expect(cmdNoZdr.headers['x-api-key']).toBeUndefined()
  })

  it('normalizes custom and CLIProxyAPI endpoints cleanly across catalog and inference wires', () => {
    expect(
      resolveCustomEndpoint('http://localhost:11434/v1/chat/completions', 'responses', 'inference')
        .href
    ).toBe('http://localhost:11434/v1/responses')
    expect(resolveCustomEndpoint('http://localhost:11434', 'chat', 'catalog').href).toBe(
      'http://localhost:11434/v1/models'
    )
    expect(
      resolveCliProxyApiEndpoint('http://127.0.0.1:8317/v1/messages', 'responses', 'inference').href
    ).toBe('http://127.0.0.1:8317/v1/responses')
  })
})

describe('mercury-upstream HTTP bounds and redaction', () => {
  it('keeps the network deadline active after headers arrive', async () => {
    vi.useFakeTimers()
    try {
      const pending = fetchBoundedText(
        async (_url, init) => {
          const signal = init?.signal
          return new Response(
            new ReadableStream({
              start(controller) {
                signal?.addEventListener('abort', () => controller.error(signal.reason), {
                  once: true
                })
              }
            })
          )
        },
        'https://api.example.test/v1/models',
        {},
        { timeoutMs: 100 }
      )
      const result = expect(pending).rejects.toThrow('Request timed out')
      await vi.advanceTimersByTimeAsync(100)
      await result
    } finally {
      vi.useRealTimers()
    }
  })

  it('follows redirects only within the allowed HTTPS suffix and blocks off-origin redirects', async () => {
    const seen: string[] = []
    const res = await fetchBoundedText(
      async (url, init) => {
        seen.push(`${init?.method ?? 'GET'} ${url}`)
        if (url === 'https://api.minimax.io/oauth/code') {
          return new Response(null, {
            status: 307,
            headers: { location: 'https://account.minimax.io/oauth/code' }
          })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
      'https://api.minimax.io/oauth/code',
      { method: 'POST', body: 'x=1' },
      { followHttpsSuffix: 'minimax.io' }
    )
    expect(res.status).toBe(200)
    expect(seen).toEqual([
      'POST https://api.minimax.io/oauth/code',
      'POST https://account.minimax.io/oauth/code'
    ])

    await expect(
      fetchBoundedText(
        async () =>
          new Response(null, {
            status: 307,
            headers: { location: 'https://minimax.io.evil.com/oauth/code' }
          }),
        'https://api.minimax.io/oauth/code',
        { method: 'POST' },
        { followHttpsSuffix: 'minimax.io' }
      )
    ).rejects.toThrow(/unexpected provider url origin/i)
  })

  it('rejects oversized responses and redacts embedded credentials', async () => {
    await expect(
      fetchBoundedText(
        async () => new Response('x'.repeat(200), { status: 200 }),
        'https://example.com/models',
        { method: 'GET' },
        { maxBytes: 100 }
      )
    ).rejects.toThrow(/maximum size/i)

    expect(
      redactSecrets('failed with Bearer secret_abc and sk-1234567890 and my-refresh-token', [
        'my-refresh-token'
      ])
    ).toBe('failed with Bearer [redacted] and [redacted] and [redacted]')
  })
})
