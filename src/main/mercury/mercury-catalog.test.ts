import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MercuryCatalogCache,
  cliProxyApiNativeProtocol,
  cliProxyApiOwnerGroup,
  deriveSupportedApi,
  discoverCatalogModels
} from './mercury-catalog'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mercury-catalog-'))
  roots.push(dir)
  return dir
}

describe('mercury-catalog public and authenticated discovery', () => {
  it('discovers public OpenRouter models and converts per-token pricing to $/1M rates', async () => {
    const root = await tempRoot()
    const cache = new MercuryCatalogCache(root)
    const models = await discoverCatalogModels({
      destination: { provider: 'openrouter' },
      secret: null,
      cache,
      nowMs: 1_000,
      fetchFn: async (url, init) => {
        expect(url).toBe('https://openrouter.ai/api/v1/models')
        const headers = new Headers(init?.headers)
        expect(headers.get('authorization')).toBeNull()
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'z-paid',
                pricing: {
                  prompt: '0.000003',
                  completion: '0.000015',
                  input_cache_read: '0.0000003',
                  input_cache_write: '0.00000375'
                }
              },
              { id: 'a-free', pricing: { prompt: '0', completion: '0' } },
              { id: 'hidden-model', visibility: 'hide' },
              { id: 'no-price' }
            ]
          }),
          { status: 200 }
        )
      }
    })
    expect(models).toEqual([
      {
        id: 'a-free',
        protocol: 'chat',
        rates: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      },
      { id: 'no-price', protocol: 'chat' },
      {
        id: 'z-paid',
        protocol: 'chat',
        rates: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
      }
    ])
  })

  it('discovers public Command Code models and derives native protocols from supported_endpoints', async () => {
    const root = await tempRoot()
    const cache = new MercuryCatalogCache(root)
    const models = await discoverCatalogModels({
      destination: { provider: 'commandcode' },
      secret: null,
      cache,
      nowMs: 1_000,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'claude-sonnet-5-5',
                supported_endpoints: ['/chat/completions', '/messages']
              },
              {
                id: 'gpt-5.4',
                supported_endpoints: ['/chat/completions', '/responses']
              },
              {
                id: 'deepseek/deepseek-v4.1-flash',
                supported_endpoints: ['/chat/completions', '/responses']
              }
            ]
          }),
          { status: 200 }
        )
    })
    expect(models).toEqual([
      { id: 'claude-sonnet-5-5', protocol: 'messages' },
      { id: 'deepseek/deepseek-v4.1-flash', protocol: 'chat' },
      { id: 'gpt-5.4', protocol: 'responses' }
    ])
    expect(deriveSupportedApi('x', ['/responses'])).toBe('responses')
  })

  it('filters OpenCode Go non-chat models, caches trusted URLs, and drops untrusted URLs', async () => {
    const root = await tempRoot()
    const cache = new MercuryCatalogCache(root)
    const models = await discoverCatalogModels({
      destination: { provider: 'opencode_go' },
      secret: 'go-secret',
      cache,
      nowMs: 1_000,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'claude-sonnet-4',
                type: 'chat',
                recommended_api: 'messages',
                api: {
                  messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' }
                }
              },
              {
                id: 'spoofed-model',
                type: 'chat',
                recommended_api: 'responses',
                api: {
                  responses: { base_url: 'https://attacker.example.com/v1' }
                }
              },
              { id: 'jev-decision', type: 'decision', recommended_api: 'chat-completions' }
            ]
          }),
          { status: 200 }
        )
    })
    expect(models).toEqual([
      { id: 'claude-sonnet-4', protocol: 'messages' },
      { id: 'spoofed-model', protocol: 'responses' }
    ])
    expect(cache.getRoute('opencode_go', 'claude-sonnet-4')).toMatchObject({
      protocol: 'messages',
      apiBaseUrl: 'https://opencode.ai/inference/go/anthropic/v1'
    })
    expect(cache.getRoute('opencode_go', 'spoofed-model')?.apiBaseUrl).toBeUndefined()
  })

  it('supports keyless custom discovery and CLIProxyAPI groups with native protocols', async () => {
    const root = await tempRoot()
    const cache = new MercuryCatalogCache(root)
    const customModels = await discoverCatalogModels({
      destination: { provider: 'custom', endpoint: 'http://localhost:11434' },
      secret: null,
      cache,
      nowMs: 1_000,
      fetchFn: async (url) => {
        expect(url).toBe('http://localhost:11434/v1/models')
        return new Response(JSON.stringify({ data: [{ id: 'llama3.3' }] }), { status: 200 })
      }
    })
    expect(customModels).toEqual([{ id: 'llama3.3', protocol: 'chat' }])

    const cpaPayload = JSON.stringify({
      data: [
        { id: 'claude-opus-4', owned_by: 'anthropic' },
        { id: 'gpt-5', owned_by: 'openai' },
        { id: 'gemini-3-pro', owned_by: 'google' },
        { id: 'devin/swe-1', owned_by: 'other' }
      ]
    })
    const allCpa = await discoverCatalogModels({
      destination: { provider: 'cliproxyapi', endpoint: 'http://127.0.0.1:8317/v1' },
      secret: null,
      cache,
      nowMs: 1_000,
      fetchFn: async () => new Response(cpaPayload, { status: 200 })
    })
    expect(allCpa).toEqual([
      { id: 'claude-opus-4', protocol: 'messages', group: 'claude' },
      { id: 'devin/swe-1', protocol: 'chat', group: 'devin' },
      { id: 'gemini-3-pro', protocol: 'chat', group: 'gemini' },
      { id: 'gpt-5', protocol: 'responses', group: 'codex' }
    ])

    const claudeOnly = await discoverCatalogModels({
      destination: {
        provider: 'cliproxyapi',
        endpoint: 'http://127.0.0.1:8317/v1',
        group: 'claude'
      },
      secret: null,
      cache,
      nowMs: 1_000,
      fetchFn: async () => new Response(cpaPayload, { status: 200 })
    })
    expect(claudeOnly).toEqual([{ id: 'claude-opus-4', protocol: 'messages', group: 'claude' }])
    expect(cliProxyApiOwnerGroup('kimi-k2', 'moonshot')).toBe('kimi')
    expect(cliProxyApiNativeProtocol('kimi')).toBe('messages')
  })

  it('handles Codex 99.0.0 -> 0.0.0 fallback on empty 200 and never retries HTTP errors', async () => {
    const root = await tempRoot()
    const cache = new MercuryCatalogCache(root)
    const calls: string[] = []
    const models = await discoverCatalogModels({
      destination: { provider: 'openai-codex', accountId: 'avatar:1' },
      secret: 'codex-tok',
      cache,
      nowMs: 1_000,
      fetchFn: async (url) => {
        calls.push(url)
        if (url.includes('99.0.0')) {
          return new Response(JSON.stringify({ models: [] }), { status: 200 })
        }
        return new Response(JSON.stringify({ models: [{ slug: 'gpt-5.5' }] }), { status: 200 })
      }
    })
    expect(calls).toEqual([
      'https://chatgpt.com/backend-api/codex/models?client_version=99.0.0',
      'https://chatgpt.com/backend-api/codex/models?client_version=0.0.0'
    ])
    expect(models).toEqual([{ id: 'gpt-5.5', protocol: 'responses' }])

    const errorCalls: string[] = []
    await expect(
      discoverCatalogModels({
        destination: { provider: 'openai-codex', accountId: 'avatar:1' },
        secret: 'codex-secret-tok',
        cache,
        nowMs: 1_000,
        fetchFn: async (url) => {
          errorCalls.push(url)
          return new Response(
            JSON.stringify({ error: { message: 'Bad token codex-secret-tok' } }),
            { status: 401 }
          )
        }
      })
    ).rejects.toThrow('Bad token [redacted]')
    expect(errorCalls).toHaveLength(1)
  })

  it('paginates Anthropic models, attaches price book rates, and rejects pagination loops', async () => {
    const root = await tempRoot()
    const cache = new MercuryCatalogCache(root)
    const models = await discoverCatalogModels({
      destination: { provider: 'anthropic' },
      secret: 'sk-ant-1',
      cache,
      nowMs: 1_000,
      fetchFn: async (url) => {
        const parsed = new URL(url)
        if (!parsed.searchParams.get('after_id')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'claude-sonnet-5-5', type: 'model' }],
              has_more: true,
              last_id: 'cursor-1'
            }),
            { status: 200 }
          )
        }
        return new Response(
          JSON.stringify({
            data: [{ id: 'claude-custom-unlisted', type: 'model' }],
            has_more: false
          }),
          { status: 200 }
        )
      }
    })
    expect(models).toEqual([
      { id: 'claude-custom-unlisted', protocol: 'messages' },
      {
        id: 'claude-sonnet-5-5',
        protocol: 'messages',
        rates: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 4 }
      }
    ])

    await expect(
      discoverCatalogModels({
        destination: { provider: 'anthropic' },
        secret: 'sk-ant-1',
        cache,
        nowMs: 1_000,
        fetchFn: async () =>
          new Response(JSON.stringify({ data: [{ id: 'a' }], has_more: true, last_id: 'loop' }), {
            status: 200
          })
      })
    ).rejects.toThrow(/pagination/i)

    await expect(
      discoverCatalogModels({
        destination: { provider: 'openai' },
        secret: null,
        cache,
        nowMs: 1_000,
        fetchFn: async () => new Response('{}', { status: 200 })
      })
    ).rejects.toThrow(/OpenAI API key/i)
  })
})
