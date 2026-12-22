import { sha256 } from '@noble/hashes/sha256'
import { act } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { computeMobileWebBundleId } from '../../../src/shared/mobile-web-bundle/manifest-contract'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { MobileWebBundleManifestRead } from '../transport/mobile-web-bundle-reply-schemas'
import { createGenerationStore } from './generation-store'
import { createFakeGenerationFileSystem } from './generation-file-system-fake'
import { deriveHostCacheKey } from './host-cache-key'
import { useMobileWebShellSession } from './use-mobile-web-shell-session'

const boundary = vi.hoisted((): { client: RpcClient | null } => ({ client: null }))
vi.mock('expo-crypto', async () => {
  const { sha256: hash } = await import('@noble/hashes/sha256')
  return {
    getRandomBytes: (length: number) => new Uint8Array(length),
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    digest: async (_algorithm: string, bytes: Uint8Array) => hash(bytes).buffer
  }
})
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: { cache: '' } }))
vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }))
vi.mock('../components/host-protocol-gates-context', () => ({
  useHostProtocolGates: () => ({
    statusPending: false,
    statusReadable: true,
    hostCapabilities: [MOBILE_WEB_BUNDLE_CAPABILITY],
    hostProtocolWindow: { protocolVersion: 10, minCompatibleMobileVersion: 1 }
  })
}))
vi.mock('../transport/host-client-hooks', () => ({
  useHostClient: () => ({ client: boundary.client, state: 'connected' })
}))

function fixture(windows: number, byte: number) {
  const bytes = new Uint8Array(windows * 1024).fill(byte)
  const assets = [
    {
      path: 'index.html',
      byteLength: bytes.byteLength,
      sha256: Buffer.from(sha256(bytes)).toString('hex'),
      contentType: 'text/html'
    }
  ]
  const manifest: MobileWebBundleManifestRead = {
    schemaVersion: 1,
    buildId: computeMobileWebBundleId(assets),
    minCompatibleRuntimeProtocolVersion: 2,
    runtimeProtocolVersion: 5,
    pageVersion: 1,
    entrypoint: 'index.html',
    totalBytes: bytes.byteLength,
    assets,
    routes: [{ pathname: '/h/[hostId]', grants: ['navigate'], canOwnHostArea: true }]
  }
  return { manifest, bytes }
}

function bundleHost(windows: number) {
  const old = fixture(windows, 65)
  const live = fixture(windows, 66)
  let current = old
  let holdOld = true
  const oldReads: number[] = []
  const liveReads: number[] = []
  const pending: (() => void)[] = []
  const client = rpcTestClient(async (method, params) => {
    if (method === 'mobileWeb.bundle.manifest') {
      return rpcOk({ manifest: current.manifest, chunkBytes: 1024 })
    }
    if (
      method !== 'mobileWeb.bundle.chunk' ||
      params === null ||
      typeof params !== 'object' ||
      !('buildId' in params) ||
      !('offset' in params) ||
      typeof params.offset !== 'number'
    ) {
      throw new Error('Unexpected bundle request')
    }
    const bundle = params.buildId === old.manifest.buildId ? old : live
    const offset = params.offset
    const reads = bundle === old ? oldReads : liveReads
    reads.push(offset)
    if (bundle === old && holdOld) {
      await new Promise<void>((resolve) => pending.push(resolve))
    }
    const bytes = bundle.bytes.subarray(offset, offset + 1024)
    return rpcOk({
      buildId: bundle.manifest.buildId,
      path: 'index.html',
      offset,
      assetByteLength: bundle.bytes.byteLength,
      sha256: bundle.manifest.assets[0]!.sha256,
      dataBase64: Buffer.from(bytes).toString('base64'),
      eof: offset + bytes.byteLength >= bundle.bytes.byteLength
    })
  })
  return {
    client,
    old,
    live,
    oldReads,
    liveReads,
    replace: () => {
      current = live
    },
    release: () => {
      holdOld = false
      for (const resolve of pending.splice(0)) {
        resolve()
      }
    }
  }
}

let releaseDownload = (): void => {}
afterEach(async () => {
  await act(async () => releaseDownload())
})

it.each([8, 80])(
  'stops a superseded %i-window download before more reads or stale cache activation',
  async (windows) => {
    const host = bundleHost(windows)
    releaseDownload = host.release
    boundary.client = host.client
    const disk = createFakeGenerationFileSystem()
    const original = createGenerationStore({ fileSystem: disk })
    const staged: string[] = []
    const committed: string[] = []
    const store = {
      ...original,
      stageGeneration: (
        hostKey: string,
        result: Parameters<typeof original.stageGeneration>[1]
      ) => {
        staged.push(result.manifest.buildId)
        return original.stageGeneration(hostKey, result)
      },
      commitGeneration: (generation: Parameters<typeof original.commitGeneration>[0]) => {
        committed.push(generation.buildId)
        return original.commitGeneration(generation)
      }
    }
    const runtime = {
      createStore: () => store,
      mintSessionId: () => 'flow-session',
      now: () => 0,
      setTimer: () => () => {}
    }
    const hook = await mountHookAsync<
      boolean,
      ReturnType<typeof useMobileWebShellSession>['state']
    >(
      (wide) =>
        useMobileWebShellSession({
          hostId: 'host-1',
          routePathname: '/h/host-1',
          wide,
          runtime
        }).state,
      true
    )
    expect(host.oldReads).toHaveLength(4)
    host.replace()
    await hook.rerenderAsync(false)
    expect(hook.current).toMatchObject({ kind: 'ready', buildId: host.live.manifest.buildId })
    expect(host.liveReads).toHaveLength(windows)
    await act(async () => {
      host.release()
    })
    const active = await store.readActiveGeneration(deriveHostCacheKey('host-1'))
    expect({
      oldReads: host.oldReads.length,
      stagedOld: staged.filter((id) => id === host.old.manifest.buildId).length,
      committedOld: committed.filter((id) => id === host.old.manifest.buildId).length,
      activeIsLive: active?.buildId === host.live.manifest.buildId
    }).toEqual({ oldReads: 4, stagedOld: 0, committedOld: 0, activeIsLive: true })
    expect(committed).toEqual([host.live.manifest.buildId])
  }
)
