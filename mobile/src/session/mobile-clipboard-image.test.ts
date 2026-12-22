import { describe, expect, it, vi } from 'vitest'
import {
  buildMobileImagePastePayload,
  computeMobileClipboardImageDownscale,
  MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS,
  normalizeMobileClipboardImageBase64,
  prepareMobileClipboardImageBase64,
  saveMobileClipboardImageAsTempFile
} from './mobile-clipboard-image'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { LogicalClientCutoverError } from '../transport/stable-logical-rpc-client'

function sent(client: ReturnType<typeof rpcTestClient>) {
  return client.sendRequest.mock.calls.map(([method, params]) => ({ method, params }))
}

describe('mobile clipboard image paste helpers', () => {
  it('strips data URL image prefixes', () => {
    expect(normalizeMobileClipboardImageBase64('data:image/png;base64,aGVsbG8=')).toBe('aGVsbG8=')
  })

  it('rejects non-base64 image data', () => {
    expect(() => normalizeMobileClipboardImageBase64('not base64!')).toThrow(
      'Clipboard image content must be base64'
    )
  })

  it('uploads mobile clipboard images in ordered chunks and commits', async () => {
    const base64 = 'a'.repeat(MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS + 4)
    const client = rpcTestClient([
      rpcOk({ uploadId: 'upload-1' }),
      rpcOk({ receivedBase64Length: MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS }),
      rpcOk({ receivedBase64Length: base64.length }),
      rpcOk('/tmp/quirky-paste-image.png')
    ])

    await expect(
      saveMobileClipboardImageAsTempFile(client, `data:image/png;base64,${base64}`, {
        connectionId: 'ssh-1'
      })
    ).resolves.toBe('/tmp/quirky-paste-image.png')

    expect(sent(client)).toEqual([
      {
        method: 'clipboard.startImageUpload',
        params: { expectedBase64Length: base64.length, connectionId: 'ssh-1' }
      },
      {
        method: 'clipboard.appendImageUploadChunk',
        params: {
          uploadId: 'upload-1',
          offset: 0,
          contentBase64: base64.slice(0, MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS)
        }
      },
      {
        method: 'clipboard.appendImageUploadChunk',
        params: {
          uploadId: 'upload-1',
          offset: MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS,
          contentBase64: base64.slice(MOBILE_CLIPBOARD_IMAGE_UPLOAD_CHUNK_BASE64_CHARS)
        }
      },
      { method: 'clipboard.commitImageUpload', params: { uploadId: 'upload-1' } }
    ])
  })

  it('falls back to the legacy single-frame image save method when needed', async () => {
    const client = rpcTestClient([
      rpcFail('missing', 'method_not_found'),
      rpcOk('/tmp/quirky-paste-image.png')
    ])

    await expect(saveMobileClipboardImageAsTempFile(client, 'aGVsbG8=')).resolves.toBe(
      '/tmp/quirky-paste-image.png'
    )

    expect(sent(client)).toEqual([
      {
        method: 'clipboard.startImageUpload',
        params: { expectedBase64Length: 8, connectionId: null }
      },
      {
        method: 'clipboard.saveImageAsTempFile',
        params: { contentBase64: 'aGVsbG8=', connectionId: null }
      }
    ])
  })

  it('aborts chunked upload state when append fails', async () => {
    const client = rpcTestClient([
      rpcOk({ uploadId: 'upload-1' }),
      rpcFail('bad chunk', 'invalid_argument'),
      rpcOk({ aborted: true })
    ])

    await expect(saveMobileClipboardImageAsTempFile(client, 'aGVsbG8=')).rejects.toThrow(
      'bad chunk'
    )
    expect(sent(client).at(-1)).toEqual({
      method: 'clipboard.abortImageUpload',
      params: { uploadId: 'upload-1' }
    })
  })

  it('restarts the upload after a logical connection cutover', async () => {
    const sendRequest = vi
      .fn()
      .mockResolvedValueOnce(rpcOk({ uploadId: 'upload-1' }))
      .mockRejectedValueOnce(new LogicalClientCutoverError())
      .mockResolvedValueOnce(rpcOk({ aborted: true }))
      .mockResolvedValueOnce(rpcOk({ uploadId: 'upload-2' }))
      .mockResolvedValueOnce(rpcOk({ receivedBase64Length: 8 }))
      .mockResolvedValueOnce(rpcOk('/tmp/quirky-paste-image.png'))

    await expect(saveMobileClipboardImageAsTempFile({ sendRequest }, 'aGVsbG8=')).resolves.toBe(
      '/tmp/quirky-paste-image.png'
    )

    expect(sendRequest.mock.calls.map(([method]) => method)).toEqual([
      'clipboard.startImageUpload',
      'clipboard.appendImageUploadChunk',
      'clipboard.abortImageUpload',
      'clipboard.startImageUpload',
      'clipboard.appendImageUploadChunk',
      'clipboard.commitImageUpload'
    ])
  })

  it('brackets generated image paths before sending to the terminal', () => {
    expect(buildMobileImagePastePayload('/tmp/quirky.png', 'claude')).toBe(
      '\x1b[200~/tmp/quirky.png\x1b[201~'
    )
    expect(buildMobileImagePastePayload('/tmp/\x1b.png', 'claude')).toBe(
      '\x1b[200~/tmp/\u241b.png\x1b[201~'
    )
  })
})

describe('mobile clipboard image downscaling', () => {
  it.each([
    ['does not downscale images already within the byte budget', [50, 100, 100, 100], null],
    // 400 chars over a 100 budget scales by sqrt(0.25) * 0.85, and 8.5 floors to 8.
    [
      'shrinks both edges by ~sqrt(budget/actual) when over the budget',
      [400, 40, 20, 100],
      { width: 17, height: 8 }
    ],
    ['refuses to downscale a zero width', [400, 0, 20, 100], null],
    ['refuses to downscale a negative height', [400, 40, -1, 100], null],
    [
      'fits the long edge of a lightweight portrait without upscaling its width',
      [80, 1500, 3000, 100, 2000],
      { width: 1000, height: 2000 }
    ]
  ] as const)('%s', (_name, [chars, width, height, budget, longEdge], size) => {
    expect(computeMobileClipboardImageDownscale(chars, width, height, budget, longEdge)).toEqual(
      size
    )
  })

  const oversized = `data:image/png;base64,${'a'.repeat(400)}`
  const prepare = (resize: Parameters<typeof prepareMobileClipboardImageBase64>[1]) =>
    prepareMobileClipboardImageBase64(
      { data: oversized, size: { width: 40, height: 20 } },
      resize,
      100
    )

  it('returns the original base64 untouched when within budget', async () => {
    const resize = vi.fn()
    const data = `data:image/png;base64,${'a'.repeat(40)}`
    await expect(
      prepareMobileClipboardImageBase64({ data, size: { width: 10, height: 10 } }, resize, 100)
    ).resolves.toBe(data)
    expect(resize).not.toHaveBeenCalled()
  })

  it('downscales oversized images in one pass when the result fits', async () => {
    const resize = vi.fn(async () => ({ data: 'b'.repeat(50), width: 17, height: 8 }))
    await expect(prepare(resize)).resolves.toBe('b'.repeat(50))
    expect(resize).toHaveBeenCalledTimes(1)
    expect(resize).toHaveBeenCalledWith(oversized, { width: 17, height: 8 })
  })

  it('retries downscaling, feeding back result dimensions, until it fits', async () => {
    const resize = vi
      .fn()
      .mockResolvedValueOnce({ data: 'b'.repeat(150), width: 17, height: 8 })
      .mockResolvedValueOnce({ data: 'c'.repeat(40), width: 7, height: 3 })
    await expect(prepare(resize)).resolves.toBe('c'.repeat(40))
    expect(resize).toHaveBeenCalledTimes(2)
    expect(resize.mock.calls[1][0]).toBe('b'.repeat(150))
    expect(resize.mock.calls[1][1]).toEqual({ width: 11, height: 5 })
  })

  it('gives up after bounded attempts and lets the downstream cap reject it', async () => {
    const resize = vi.fn(async () => ({ data: 'b'.repeat(150), width: 5, height: 5 }))
    await expect(prepare(resize)).resolves.toBe('b'.repeat(150))
    expect(resize).toHaveBeenCalledTimes(3)
  })
})
