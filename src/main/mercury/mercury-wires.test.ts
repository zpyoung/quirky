import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { chatUsageMeter, parseChatBody } from './mercury-chat-wire'
import {
  parseMessagesBody,
  providerFault,
  sanitizedProviderError,
  usageMeter
} from './mercury-messages-wire'
import { parseResponsesBody, responsesUsageMeter } from './mercury-responses-wire'
import { MERCURY_MAX_OUTPUT_TOKENS, type MercuryObservedUsage } from './mercury-spend-gate'
import { classifyProviderFault, formatSanitizedProviderError } from './mercury-provider-wire'

function emptyUsage(): MercuryObservedUsage {
  return {
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null
  }
}

async function meterChunks(
  meter: NodeJS.ReadWriteStream,
  chunks: (string | Buffer)[]
): Promise<Buffer> {
  const out = new PassThrough()
  const received: Buffer[] = []
  out.on('data', (chunk: Buffer) => received.push(chunk))
  const done = new Promise<Buffer>((resolve, reject) => {
    out.once('end', () => resolve(Buffer.concat(received)))
    out.once('error', reject)
  })
  meter.pipe(out)
  for (const chunk of chunks) {
    meter.write(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
  }
  meter.end()
  return done
}

describe('parseChatBody', () => {
  it('bounds omitted or null output caps and injects streaming usage', () => {
    const raw = Buffer.from(
      JSON.stringify({
        model: 'gpt-5.2',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: null,
        stream: true
      })
    )
    const parsed = parseChatBody(raw, 'gpt-5.2')
    expect(typeof parsed).toBe('object')
    if (typeof parsed === 'string') {
      throw new Error(parsed)
    }
    expect(parsed.maxTokens).toBe(MERCURY_MAX_OUTPUT_TOKENS)
    expect(parsed.shape?.maxOutputTokens).toBe(MERCURY_MAX_OUTPUT_TOKENS)
    expect(JSON.parse(parsed.text)).toEqual({
      model: 'gpt-5.2',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      max_completion_tokens: MERCURY_MAX_OUTPUT_TOKENS,
      stream_options: { include_usage: true }
    })
  })

  it('enforces model, safe client tools, n=1, and streaming usage opt-in', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ model: 'other', messages: [] }, 'This profile may call only the model you chose for it.'],
      [{ model: 'gpt-5.2', messages: [], n: 2 }, 'n must be 1.'],
      [
        { model: 'gpt-5.2', messages: [], stream: true, stream_options: { include_usage: false } },
        'stream_options.include_usage must be true when streaming.'
      ],
      [
        { model: 'gpt-5.2', messages: [], stream: false, stream_options: { include_usage: true } },
        'stream_options is only allowed when stream is true.'
      ],
      [
        { model: 'gpt-5.2', messages: [], tools: [{ type: 'web_search' }] },
        'Mercury may use only client function tools.'
      ],
      [
        { model: 'gpt-5.2', messages: [], tools: [{ type: 'function' }] },
        'Mercury may use only client function tools.'
      ],
      [
        { model: 'gpt-5.2', messages: [], tool_choice: { type: 'web_search' } },
        'Mercury may select only client function tools.'
      ],
      [
        { model: 'gpt-5.2', messages: [], max_completion_tokens: MERCURY_MAX_OUTPUT_TOKENS + 1 },
        `max_completion_tokens must be a whole number up to ${MERCURY_MAX_OUTPUT_TOKENS}.`
      ],
      [
        { model: 'gpt-5.2', messages: [], web_search_options: {} },
        'Mercury may not send the web_search_options field.'
      ]
    ]
    for (const [body, expected] of cases) {
      expect(parseChatBody(Buffer.from(JSON.stringify(body)), 'gpt-5.2')).toBe(expected)
    }
  })

  it('accepts safe client tools, reasoning fields, image counts, and marks file blocks unbounded', () => {
    const withImage = parseChatBody(
      Buffer.from(
        JSON.stringify({
          model: 'gpt-5.2',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'look' },
                { type: 'image_url', image_url: { url: 'https://example.com/a.png' } }
              ]
            }
          ],
          tools: [{ type: 'function', function: { name: 'bash', parameters: {} } }],
          tool_choice: 'auto',
          reasoning_effort: 'medium',
          reasoning: { effort: 'medium' },
          service_tier: 'auto',
          max_tokens: 512
        })
      ),
      'gpt-5.2'
    )
    expect(typeof withImage).toBe('object')
    if (typeof withImage === 'string') {
      throw new Error(withImage)
    }
    expect(withImage.shape?.imageBlocks).toBe(1)
    expect(withImage.shape?.maxOutputTokens).toBe(512)

    const withFile = parseChatBody(
      Buffer.from(
        JSON.stringify({
          model: 'gpt-5.2',
          messages: [{ role: 'user', content: [{ type: 'file', file: { file_id: 'f1' } }] }]
        })
      ),
      'gpt-5.2'
    )
    expect(typeof withFile).toBe('object')
    if (typeof withFile !== 'string') {
      expect(withFile.shape).toBeNull()
    }
  })
})

describe('parseResponsesBody', () => {
  it('bounds omitted max_output_tokens and preserves reasoning/include/store fields', () => {
    const parsed = parseResponsesBody(
      Buffer.from(
        JSON.stringify({
          model: 'gpt-5.2-codex',
          instructions: 'be brief',
          input: [
            { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque' },
            {
              role: 'user',
              content: [
                { type: 'input_text', text: 'hi' },
                { type: 'input_image', image_url: 'data:image/png;base64,AA==' }
              ]
            },
            {
              type: 'function_call_output',
              call_id: 'call_1',
              output: [{ type: 'input_image', image_url: 'data:image/png;base64,AA==' }]
            }
          ],
          tools: [{ type: 'function', name: 'bash', parameters: {} }],
          tool_choice: 'auto',
          reasoning: { effort: 'high' },
          include: ['reasoning.encrypted_content'],
          store: false,
          stream: true
        })
      ),
      'gpt-5.2-codex'
    )
    expect(typeof parsed).toBe('object')
    if (typeof parsed === 'string') {
      throw new Error(parsed)
    }
    expect(parsed.maxTokens).toBe(MERCURY_MAX_OUTPUT_TOKENS)
    expect(parsed.shape?.imageBlocks).toBe(2)
    expect(JSON.parse(parsed.text)).toMatchObject({
      max_output_tokens: MERCURY_MAX_OUTPUT_TOKENS,
      store: false
    })
  })

  it('rejects server tools, background/prompt/previous_response_id, and marks item_reference unbounded', () => {
    const blocked: [Record<string, unknown>, string][] = [
      [
        { model: 'gpt-5.2-codex', input: 'hi', tools: [{ type: 'web_search_preview' }] },
        'Mercury may use only client function tools.'
      ],
      [
        { model: 'gpt-5.2-codex', input: 'hi', tools: [{ type: 'mcp', server_label: 'x' }] },
        'Mercury may use only client function tools.'
      ],
      [
        { model: 'gpt-5.2-codex', input: 'hi', background: true },
        'Mercury may not send the background field.'
      ],
      [
        { model: 'gpt-5.2-codex', input: 'hi', previous_response_id: 'resp_prev' },
        'Mercury may not send the previous_response_id field.'
      ]
    ]
    for (const [body, expected] of blocked) {
      expect(parseResponsesBody(Buffer.from(JSON.stringify(body)), 'gpt-5.2-codex')).toBe(expected)
    }

    const itemRef = parseResponsesBody(
      Buffer.from(
        JSON.stringify({
          model: 'gpt-5.2-codex',
          input: [{ type: 'item_reference', id: 'item_1' }]
        })
      ),
      'gpt-5.2-codex'
    )
    expect(typeof itemRef).toBe('object')
    if (typeof itemRef !== 'string') {
      expect(itemRef.shape).toBeNull()
    }
  })
})

describe('parseMessagesBody', () => {
  it('flags unsafe server tools while keeping shape null for token-billed bound-unavailable', () => {
    const parsed = parseMessagesBody(
      Buffer.from(
        JSON.stringify({
          model: 'claude-sonnet-5-5',
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 100,
          tools: [{ type: 'web_search_20260318', name: 'web_search' }]
        })
      ),
      'claude-sonnet-5-5'
    )
    expect(typeof parsed).toBe('object')
    if (typeof parsed !== 'string') {
      expect(parsed.unsafeTools).toBe(true)
      expect(parsed.shape).toBeNull()
    }
  })
})

describe('usage metering across wires', () => {
  it('handles CRLF, split UTF-8, [DONE], missing trailing newline, and large response.completed lines', async () => {
    const chatUsage = emptyUsage()
    const chatChunks = [
      'data: {"choices":[{"delta":{"content":"€"}}],"usage":null}\r\n\r\n',
      'data: {"choices":[],"usage":{"prompt_tokens":200,"completion_tokens":25,"prompt_tokens_details":{"cached_tokens":50}}}\r\n\r\n',
      'data: [DONE]'
    ]
    await meterChunks(chatUsageMeter(chatUsage, true), chatChunks)
    expect(chatUsage).toEqual({
      inputTokens: 150,
      outputTokens: 25,
      cacheReadTokens: 50,
      cacheWriteTokens: null
    })

    const hugeText = 'a'.repeat(350_000)
    const respUsage = emptyUsage()
    const completed = JSON.stringify({
      type: 'response.completed',
      response: {
        id: 'resp_big',
        output: [{ type: 'message', content: [{ type: 'output_text', text: hugeText }] }],
        usage: {
          input_tokens: 500,
          input_tokens_details: { cached_tokens: 100 },
          output_tokens: 40
        }
      }
    })
    await meterChunks(responsesUsageMeter(respUsage, true), [
      `data: ${completed.slice(0, 120_000)}`,
      completed.slice(120_000)
    ])
    expect(respUsage).toEqual({
      inputTokens: 400,
      outputTokens: 40,
      cacheReadTokens: 100,
      cacheWriteTokens: null
    })

    const msgUsage = emptyUsage()
    const utf8Part = Buffer.from(
      '{"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}'
    )
    await meterChunks(usageMeter(msgUsage, true), [
      Buffer.from('data: '),
      utf8Part.subarray(0, 20),
      utf8Part.subarray(20),
      Buffer.from('\n\ndata: {"type":"message_delta","usage":{"output_tokens":9}}\n')
    ])
    expect(msgUsage).toEqual({
      inputTokens: 10,
      outputTokens: 9,
      cacheReadTokens: null,
      cacheWriteTokens: null
    })
  })

  it('ignores negative or non-numeric usage counts so settlement stays uncertain', async () => {
    const usage = emptyUsage()
    await meterChunks(chatUsageMeter(usage, false), [
      JSON.stringify({ usage: { prompt_tokens: -10, completion_tokens: '5' } })
    ])
    expect(usage).toEqual(emptyUsage())
  })
})

describe('fault classification and secret redaction', () => {
  it('distinguishes OpenAI 429 insufficient_quota from rate-limit and parses HTTP-date retry-after', () => {
    expect(
      providerFault(
        429,
        Buffer.from(
          JSON.stringify({
            error: { type: 'insufficient_quota', code: 'insufficient_quota', message: 'quota' }
          })
        ),
        '30',
        10_000
      )
    ).toEqual({ kind: 'credit-exhausted', at: 10_000, retryAt: 40_000 })
    expect(
      classifyProviderFault(
        429,
        Buffer.from('{"error":{"code":"quota_exceeded"}}'),
        {
          'x-ratelimit-reset-requests': '1m5s',
          'x-ratelimit-reset-tokens': '2m300ms'
        },
        10_000
      )
    ).toEqual({ kind: 'credit-exhausted', at: 10_000, retryAt: 130_300 })

    expect(
      providerFault(
        401,
        Buffer.from(JSON.stringify({ error: { code: 'invalid_api_key', message: 'bad' } })),
        undefined,
        10_000
      )
    ).toEqual({ kind: 'credential-rejected', at: 10_000, retryAt: null })

    const retryDate = 'Wed, 21 Oct 2026 00:01:00 GMT'
    expect(providerFault(429, null, retryDate, 10_000)).toEqual({
      kind: 'rate-limited',
      at: 10_000,
      retryAt: Date.parse(retryDate)
    })
  })

  it('redacts OpenAI/xAI/JWT/Bearer/custom secrets across protocols', () => {
    const body = Buffer.from(
      JSON.stringify({
        error: {
          type: 'authentication_error',
          message:
            'Bad sk-proj-abcdef1234567890, xai-abcdef1234567890, eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.sig123456, Bearer tok_custom_999999, custom-key-abcde'
        }
      })
    )
    const formatted = formatSanitizedProviderError('chat', 401, body, ['custom-key-abcde'])
    expect(JSON.parse(formatted)).toEqual({
      error: {
        type: 'authentication_error',
        message: 'Bad [redacted], [redacted], [redacted], Bearer [redacted], [redacted]'
      }
    })
    expect(
      sanitizedProviderError(
        401,
        Buffer.from('{"error":{"type":"authentication_error","message":"sk-ant-1234"}}')
      )
    ).toBe('{"type":"error","error":{"type":"authentication_error","message":"[redacted]"}}')
  })
})
