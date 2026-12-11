import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL
} from '../shared/browser-passkey-request'
import {
  installBrowserPasskeyRequestWatch,
  PRELOAD_BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  PRELOAD_BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL
} from './browser-passkey-request-watch'

// Like Chromium with no authenticator: the request waits until its signal aborts.
function waitForAbort(signal?: AbortSignal | null): Promise<Credential | null> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason))
  })
}

class PendingCredentialsContainer {
  get(options?: CredentialRequestOptions): Promise<Credential | null> {
    return waitForAbort(options?.signal)
  }
  create(options?: CredentialCreationOptions): Promise<Credential | null> {
    return waitForAbort(options?.signal)
  }
}

const original = Object.getOwnPropertyDescriptor(globalThis, 'CredentialsContainer')
const originalGet = PendingCredentialsContainer.prototype.get
const originalCreate = PendingCredentialsContainer.prototype.create

function install(): {
  credentials: PendingCredentialsContainer
  reports: boolean[]
  cancel: () => void
} {
  vi.stubGlobal('window', new EventTarget())
  Object.defineProperty(globalThis, 'CredentialsContainer', {
    configurable: true,
    value: PendingCredentialsContainer
  })
  const reports: boolean[] = []
  const cancel = installBrowserPasskeyRequestWatch((pending) => reports.push(pending))
  return { credentials: new PendingCredentialsContainer(), reports, cancel }
}

const publicKey = { challenge: new Uint8Array(32) }

afterEach(() => {
  vi.unstubAllGlobals()
  PendingCredentialsContainer.prototype.get = originalGet
  PendingCredentialsContainer.prototype.create = originalCreate
  if (original) {
    Object.defineProperty(globalThis, 'CredentialsContainer', original)
  } else {
    Reflect.deleteProperty(globalThis, 'CredentialsContainer')
  }
})

describe('installBrowserPasskeyRequestWatch', () => {
  it('matches the shared passkey IPC channel names', () => {
    expect(PRELOAD_BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL).toBe(
      BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL
    )
    expect(PRELOAD_BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL).toBe(
      BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL
    )
  })

  it('reports a pending passkey request and cancels it as the user would', async () => {
    const { credentials, reports, cancel } = install()
    const request = credentials.get({ publicKey })
    expect(reports).toEqual([true])

    cancel()
    await expect(request).rejects.toMatchObject({ name: 'NotAllowedError' })
    expect(reports).toEqual([true, false])
  })

  it('does not cancel a request for a synthetic pagehide signal', async () => {
    const { credentials, reports, cancel } = install()
    const request = credentials.get({ publicKey })
    window.dispatchEvent(new Event('pagehide'))
    expect(reports).toEqual([true])
    cancel()
    await expect(request).rejects.toMatchObject({ name: 'NotAllowedError' })
  })

  it('installs nothing in an insecure document, which has no credentials API', () => {
    Reflect.deleteProperty(globalThis, 'CredentialsContainer')
    const reports: boolean[] = []
    const cancel = installBrowserPasskeyRequestWatch((pending) => reports.push(pending))
    cancel()
    expect(reports).toEqual([])
  })

  it('ignores conditional requests, which wait on autofill', () => {
    const { credentials, reports } = install()
    void credentials.get({ publicKey, mediation: 'conditional' })
    expect(reports).toEqual([])
  })

  it("keeps the page's own abort signal working", async () => {
    const { credentials, reports } = install()
    const page = new AbortController()
    const request = credentials.get({ publicKey, signal: page.signal })
    page.abort(new DOMException('page gave up', 'AbortError'))
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(reports).toEqual([true, false])
  })
})
