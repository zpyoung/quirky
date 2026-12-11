import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installElectronProxyRequestGuard } from './electron-proxy-request-guard'
import {
  applyProxySettingsToSession,
  awaitProxySessionApplication,
  resetSessionProxyApplicationForTests,
  retireProxySessionApplication
} from './proxy-settings'

function createSession() {
  let listener:
    | ((details: unknown, callback: (result: { cancel?: boolean }) => void) => void)
    | null = null
  const proxySession = {
    resolveProxy: vi.fn(async () => 'DIRECT'),
    setProxy: vi.fn(async () => {}),
    closeAllConnections: vi.fn(async () => {}),
    webRequest: {
      onBeforeRequest: vi.fn(
        (
          next:
            | ((details: unknown, callback: (result: { cancel?: boolean }) => void) => void)
            | null
        ) => {
          listener = next
        }
      )
    }
  }
  return {
    proxySession,
    request: (callback: (result: { cancel?: boolean }) => void) => listener?.({}, callback)
  }
}

describe('default-session proxy request guard', () => {
  beforeEach(() => vi.clearAllMocks())

  it('holds renderer requests until a delayed proxy transition settles', async () => {
    const { proxySession, request } = createSession()
    let finishWrite: (() => void) | undefined
    proxySession.setProxy.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishWrite = resolve))
    )
    resetSessionProxyApplicationForTests(proxySession)
    const onRequest = vi.fn()
    const redirect = { redirectURL: 'https://redirect.example/' }
    const onAllowed = vi.fn(() => redirect)
    installElectronProxyRequestGuard(proxySession as never, undefined, onRequest, onAllowed)

    const applying = applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.example:8080' },
      { env: {} }
    )
    const callback = vi.fn()
    request(callback)
    expect(onRequest).toHaveBeenCalledOnce()
    expect(callback).not.toHaveBeenCalled()
    expect(onAllowed).not.toHaveBeenCalled()

    await vi.waitFor(() => expect(proxySession.setProxy).toHaveBeenCalledOnce())
    finishWrite?.()
    await applying
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(redirect))
    expect(onRequest).toHaveBeenCalledOnce()
  })

  it('does not release a held request if the next proxy transition starts as its wait settles', async () => {
    const { proxySession, request } = createSession()
    const secondWrite = Promise.withResolvers<void>()
    const finishSecond = Promise.withResolvers<void>()
    proxySession.setProxy
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(() => {
        secondWrite.resolve()
        return finishSecond.promise
      })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proxy guard only reads the stub's webRequest and proxy methods.
    installElectronProxyRequestGuard(proxySession as never)
    void applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://first.example:8080' },
      { env: {} }
    )
    const applying = awaitProxySessionApplication(proxySession).then(() =>
      applyProxySettingsToSession(
        proxySession,
        { httpProxyUrl: 'http://second.example:8080' },
        { env: {} }
      )
    )
    const response = Promise.withResolvers<{ cancel?: boolean }>()
    const callback = vi.fn(response.resolve)
    request(callback)
    await secondWrite.promise
    expect(callback).not.toHaveBeenCalled()
    finishSecond.resolve()
    await applying
    await expect(response.promise).resolves.toEqual({})
  })

  it('keeps renderer requests blocked across a transient retry', async () => {
    const { proxySession, request } = createSession()
    let finishRetry: (() => void) | undefined
    proxySession.setProxy
      .mockRejectedValueOnce(new Error('transient proxy failure'))
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finishRetry = resolve)))
    resetSessionProxyApplicationForTests(proxySession)
    installElectronProxyRequestGuard(proxySession as never)

    const applying = applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.example:8080' },
      { env: {} }
    )
    const callback = vi.fn()
    request(callback)

    await vi.waitFor(() => expect(proxySession.setProxy).toHaveBeenCalledTimes(2))
    expect(callback).not.toHaveBeenCalled()
    finishRetry?.()
    await applying
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith({}))
  })

  it('recovers after two transient failures without another settings transition', async () => {
    const { proxySession, request } = createSession()
    proxySession.setProxy
      .mockRejectedValueOnce(new Error('first transient proxy failure'))
      .mockRejectedValueOnce(new Error('second transient proxy failure'))
    resetSessionProxyApplicationForTests(proxySession)
    installElectronProxyRequestGuard(proxySession as never)

    const applying = applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.example:8080' },
      { env: {} }
    )
    const callback = vi.fn()
    request(callback)

    await vi.waitFor(() => expect(proxySession.setProxy).toHaveBeenCalledTimes(2))
    expect(callback).not.toHaveBeenCalled()
    await applying
    expect(proxySession.setProxy).toHaveBeenCalledTimes(3)
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith({}))
  })

  it('cancels renderer requests after proxy application fails', async () => {
    const { proxySession, request } = createSession()
    proxySession.setProxy.mockRejectedValue(new Error('proxy apply failed'))
    resetSessionProxyApplicationForTests(proxySession)
    installElectronProxyRequestGuard(proxySession as never)

    await expect(
      applyProxySettingsToSession(
        proxySession,
        { httpProxyUrl: 'http://proxy.example:8080' },
        { env: {} }
      )
    ).rejects.toThrow('proxy apply failed')
    const callback = vi.fn()
    request(callback)

    expect(callback).toHaveBeenCalledWith({ cancel: true })
  })

  it('does not run an extension redirect after the request has been blocked', async () => {
    const { proxySession, request } = createSession()
    await applyProxySettingsToSession(proxySession, { httpProxyUrl: '' }, { env: {} })
    const onAllowed = vi.fn(() => ({ redirectURL: 'https://redirect.example/' }))
    installElectronProxyRequestGuard(proxySession as never, () => true, undefined, onAllowed)
    const callback = vi.fn()
    request(callback)
    expect(callback).toHaveBeenCalledWith({ cancel: true })
    expect(onAllowed).not.toHaveBeenCalled()
  })

  it('cancels exactly once if the extension decision throws after proxy readiness', async () => {
    const { proxySession, request } = createSession()
    await applyProxySettingsToSession(proxySession, { httpProxyUrl: '' }, { env: {} })
    const onAllowed = (): never => {
      throw new Error('Request rule could not be decided')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard only reads the stub's webRequest and proxy methods.
    installElectronProxyRequestGuard(proxySession as never, undefined, undefined, onAllowed)
    const callback = vi.fn()
    request(callback)
    expect(callback.mock.calls).toEqual([[{ cancel: true }]])
  })

  it('cancels session requests after permanent retirement without a WebContents', async () => {
    const { proxySession, request } = createSession()
    resetSessionProxyApplicationForTests(proxySession)
    installElectronProxyRequestGuard(proxySession as never)
    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.example:8080' },
      { env: {} }
    )

    await retireProxySessionApplication(proxySession)
    const callback = vi.fn()
    request(callback)

    expect(callback).toHaveBeenCalledWith({ cancel: true })
  })
})
