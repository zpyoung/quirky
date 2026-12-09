import { mkdtemp, readdir, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_DOWNLOAD_COPY_FRAME_KIND } from '../../shared/browser-download-copy-stream'
import type {
  RemoteRuntimeSubscription,
  RemoteRuntimeSubscriptionCallbacks
} from '../../shared/remote-runtime-client'
import { advanceRuntimeEnvironmentTransportGeneration } from '../ipc/runtime-environments/runtime-environment-transport-generation'
import {
  cancelBrowserServerDownloadCopy,
  copyBrowserServerDownloadHere
} from './browser-server-download-copy'

const mocks = vi.hoisted(() => ({
  downloads: '',
  subscription:
    vi.fn<
      (
        connection: unknown,
        method: string,
        params: unknown,
        timeout: number,
        callbacks: RemoteRuntimeSubscriptionCallbacks
      ) => Promise<RemoteRuntimeSubscription>
    >(),
  staging: vi.fn<(handle: FileHandle) => void>(),
  beforeLink: vi.fn<(path: string) => Promise<void>>(),
  environment: { id: 'env', runtimeId: 'runtime-id', pairingRevision: 8 }
}))

vi.mock('electron', () => ({ app: { getPath: () => mocks.downloads } }))
vi.mock('../../shared/runtime-environment-store', () => ({
  resolveEnvironment: () => mocks.environment
}))
vi.mock('../../shared/runtime-environments', () => ({
  getPreferredPairedRuntimeConnection: vi.fn()
}))
vi.mock('../../shared/remote-runtime-client', () => ({
  subscribeRemoteRuntimeRequest: mocks.subscription
}))
vi.mock('../ipc/runtime-environments/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => mocks.downloads
}))
vi.mock('../ipc/runtime-environments/runtime-environment-managed-tunnel', () => ({
  resolveManagedRuntimeEnvironment: async () => mocks.environment
}))
vi.mock('../ipc/runtime-environments/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../ipc/runtime-environments/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: vi.fn(async () => ({}))
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    open: async (path: string, flags: string) => {
      const handle = await fs.open(path, flags)
      if (flags === 'wx') {
        mocks.staging(handle)
      }
      return handle
    },
    link: async (source: string, target: string) => {
      await mocks.beforeLink(target)
      await fs.link(source, target)
    }
  }
})

const request = {
  environmentId: 'env',
  copyId: 'copy',
  filename: 'report.pdf',
  expectedEnvironmentRuntimeId: 'runtime-id',
  expectedEnvironmentPairingRevision: 8
}
const OWNER = 27
const bytes = Uint8Array.of(BROWSER_DOWNLOAD_COPY_FRAME_KIND, 42, 17)

beforeEach(async () => {
  mocks.downloads = await mkdtemp(join(tmpdir(), 'quirky-server-copy-'))
  mocks.staging.mockReset()
  mocks.beforeLink.mockReset()
  mocks.subscription.mockReset()
})
afterEach(async () => {
  await rm(mocks.downloads, { recursive: true, force: true })
})

async function startCopy() {
  const connected = Promise.withResolvers<RemoteRuntimeSubscriptionCallbacks>()
  const close = vi.fn()
  mocks.subscription.mockImplementationOnce(
    async (_connection, _method, _params, _timeout, callbacks) => {
      connected.resolve(callbacks)
      return {
        requestId: 'copy',
        close,
        sendBinary: () => {
          callbacks.onResponse({
            id: 'copy',
            ok: true,
            result: { type: 'end' },
            _meta: { runtimeId: 'runtime-id' }
          })
          return true
        }
      }
    }
  )
  const done = copyBrowserServerDownloadHere(request, OWNER, new AbortController().signal)
  void done.catch(connected.reject)
  const callbacks = await connected.promise
  callbacks.onResponse({
    id: 'copy',
    ok: true,
    result: { type: 'start', size: bytes.length - 1 },
    _meta: { runtimeId: 'runtime-id' }
  })
  return { done, close, callbacks }
}

describe('server download copy lifecycle', () => {
  it('cancels only from the requesting renderer and leaves no staged file', async () => {
    const { done, close } = await startCopy()
    expect(cancelBrowserServerDownloadCopy(request.copyId, OWNER + 1)).toBe(false)
    expect(cancelBrowserServerDownloadCopy(request.copyId, OWNER)).toBe(true)
    await expect(done).resolves.toEqual({ canceled: true })
    expect(close).toHaveBeenCalledOnce()
    await expect(readdir(mocks.downloads)).resolves.toEqual([])
  })

  it('drains a failed write after Cancel and reports that failure', async () => {
    const writing = Promise.withResolvers<void>()
    const failWrite = Promise.withResolvers<never>()
    mocks.staging.mockImplementationOnce((handle) => {
      vi.spyOn(handle, 'write').mockImplementationOnce(() => {
        writing.resolve()
        return failWrite.promise
      })
    })
    const { callbacks, done } = await startCopy()
    callbacks.onBinary?.(bytes)
    await writing.promise
    const outcome = expect(done).rejects.toThrow('disk full')
    expect(cancelBrowserServerDownloadCopy(request.copyId, OWNER)).toBe(true)
    failWrite.reject(new Error('disk full'))
    await outcome
    await expect(readdir(mocks.downloads)).resolves.toEqual([])
  })

  it.each(['sync', 'close'] as const)(
    'reports staging %s failure without publishing a file',
    async (stage) => {
      mocks.staging.mockImplementationOnce((handle) => {
        const real = handle[stage].bind(handle)
        vi.spyOn(handle, stage).mockImplementationOnce(async () => {
          await real()
          throw new Error(`${stage} failed`)
        })
      })
      const { callbacks, done } = await startCopy()
      const outcome = expect(done).rejects.toThrow(`${stage} failed`)
      callbacks.onBinary?.(bytes)
      await outcome
      await expect(readdir(mocks.downloads)).resolves.toEqual([])
    }
  )

  it('keeps a user file created during failed promotion and refuses late Cancel', async () => {
    const publishing = Promise.withResolvers<string>()
    const failPromotion = Promise.withResolvers<void>()
    mocks.beforeLink.mockImplementationOnce(async (target) => {
      publishing.resolve(target)
      await failPromotion.promise
    })
    const { callbacks, done } = await startCopy()
    callbacks.onBinary?.(bytes)
    const target = await publishing.promise
    const outcome = expect(done).rejects.toThrow('promotion failed')
    expect(cancelBrowserServerDownloadCopy(request.copyId, OWNER)).toBe(false)
    await writeFile(target, 'user file')
    failPromotion.reject(new Error('promotion failed'))
    await outcome
    await expect(readdir(mocks.downloads)).resolves.toEqual(['report.pdf'])
    await expect(readFile(target, 'utf8')).resolves.toBe('user file')
  })

  it('retires its socket when the environment changes instead of reporting Cancel', async () => {
    const { close, done } = await startCopy()
    const outcome = expect(done).rejects.toThrow('connection to the server changed')
    advanceRuntimeEnvironmentTransportGeneration(request.environmentId)
    expect(cancelBrowserServerDownloadCopy(request.copyId, OWNER)).toBe(false)
    await outcome
    expect(close).toHaveBeenCalledOnce()
    await expect(readdir(mocks.downloads)).resolves.toEqual([])
  })
})
