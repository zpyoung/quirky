import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadWebStoreCrx } from './web-store-download'

const ID = 'nngceckbapebfimnlniiiahkandclblb'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function redirect(location: string, cancel: () => void, status = 302): Response {
  return new Response(new ReadableStream({ cancel }), { status, headers: { location } })
}

describe('Web Store download containment', () => {
  it.each([
    'http://clients2.google.com/file',
    'https://clients2.google.com.foreign.invalid/file',
    'https://notgoogle.com/file',
    'https://docs.google.com/file',
    'https://unrelated.googleusercontent.com/file',
    'https://member@clients2.google.com/file',
    'https://clients2.google.com:444/file',
    '//foreign.invalid/back-to-google',
    'https://['
  ])('cancels and rejects %s without following it', async (location) => {
    const cancel = vi.fn()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(redirect(location, cancel))
    vi.stubGlobal('fetch', fetcher)

    await expect(downloadWebStoreCrx(ID)).rejects.toThrow('untrusted address')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('permits relative and allowlisted redirects but still verifies the final body', async () => {
    const cancel = vi.fn()
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(redirect('/next', cancel, 307))
      .mockResolvedValueOnce(
        redirect('https://downloads.googleusercontent.com/package.crx', cancel, 308)
      )
      .mockResolvedValueOnce(new Response('not a signed CRX'))
    vi.stubGlobal('fetch', fetcher)

    await expect(downloadWebStoreCrx(ID)).rejects.toThrow('Not a CRX file')
    const [initial] = fetcher.mock.calls
    const url = new URL(String(initial[0]))
    expect(`${url.origin}${url.pathname}`).toBe('https://clients2.google.com/service/update2/crx')
    expect(new URLSearchParams(url.searchParams.get('x') ?? '').get('id')).toBe(ID)
    expect(fetcher.mock.calls.slice(1).map(([target]) => String(target))).toEqual([
      'https://clients2.google.com/next',
      'https://downloads.googleusercontent.com/package.crx'
    ])
    expect(
      fetcher.mock.calls.every(
        ([, init]) => init?.redirect === 'manual' && init.credentials === 'omit'
      )
    ).toBe(true)
    expect(cancel).toHaveBeenCalledTimes(2)
  })

  it('bounds redirect loops and releases every ignored body', async () => {
    const cancel = vi.fn()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => redirect('/loop', cancel))
    vi.stubGlobal('fetch', fetcher)

    await expect(downloadWebStoreCrx(ID)).rejects.toThrow('too many redirects')
    expect(fetcher).toHaveBeenCalledTimes(21)
    expect(cancel).toHaveBeenCalledTimes(21)
  })

  it.each([
    { status: 503, headers: new Headers(), message: 'download failed (503)' },
    {
      status: 200,
      headers: new Headers({ 'content-length': String(256 * 1024 * 1024 + 1) }),
      message: 'download is too large'
    }
  ])('retires the rejected transfer: $message', async ({ status, headers, message }) => {
    const cancel = vi.fn()
    const body = new ReadableStream({ cancel })
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status, headers }))
    vi.stubGlobal('fetch', fetcher)

    await expect(downloadWebStoreCrx(ID)).rejects.toThrow(message)
    expect(cancel).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
  })

  it('enforces the streamed byte cap even without Content-Length', async () => {
    const cancel = vi.fn()
    const chunk = new Uint8Array(8 * 1024 * 1024)
    const body = new ReadableStream({ pull: (controller) => controller.enqueue(chunk), cancel })
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(body)))

    await expect(downloadWebStoreCrx(ID)).rejects.toThrow('download is too large')
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('rejects an invalid or pre-cancelled download before making a request', async () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    const stop = new Error('installer cancelled')
    await expect(downloadWebStoreCrx(`${ID.slice(1)}\n`)).rejects.toThrow(
      'Invalid Chrome extension ID'
    )
    await expect(downloadWebStoreCrx(ID, AbortSignal.abort(stop))).rejects.toBe(stop)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('aborts a stalled request', async () => {
    vi.useFakeTimers()
    const stalled = Promise.withResolvers<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((_url, init) => {
        const signal = init?.signal
        signal?.addEventListener('abort', () => stalled.reject(signal.reason), { once: true })
        return stalled.promise
      })
    )
    const result = expect(downloadWebStoreCrx(ID)).rejects.toThrow('download timed out')
    await vi.advanceTimersByTimeAsync(30_000)
    await result
  })
})
