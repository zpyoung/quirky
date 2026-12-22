import { sha256 } from '@noble/hashes/sha256'
import { computeMobileWebBundleId } from '../../../src/shared/mobile-web-bundle/manifest-contract'
import { MobileWebBundleFetchError } from './mobile-web-bundle-fetch-refusal'

/** `expo-crypto`'s digest, hashed before it resolves as the native module's is. */
export function expoCryptoDigestStub() {
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    digest: async (_algorithm: string, data: Uint8Array) => sha256(data).buffer
  }
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function sha256Hex(bytes: Uint8Array): string {
  return toHex(sha256(bytes))
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

export function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** Deterministic and incompressible, like the bundle's images and fonts. */
export function noiseBytes(byteLength: number, seed = 0): Uint8Array {
  let state = 0x9e3779b9 ^ seed
  return Uint8Array.from({ length: byteLength }, () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state & 0xff
  })
}

/** The manifest a host publishes for these files, under the id that is their digest. */
export function publishedBundle(files: Record<string, Uint8Array>, contentType = 'text/plain') {
  const assets = Object.entries(files)
    .map(([path, content]) => ({
      path,
      sha256: sha256Hex(content),
      byteLength: content.byteLength,
      contentType
    }))
    .sort((left, right) => (left.path < right.path ? -1 : 1))
  return {
    schemaVersion: 1,
    buildId: computeMobileWebBundleId(assets),
    desktopVersion: '1.4.200',
    minCompatibleRuntimeProtocolVersion: 2,
    runtimeProtocolVersion: 2,
    entrypoint: assets[0]!.path,
    totalBytes: assets.reduce((total, entry) => total + entry.byteLength, 0),
    assets
  }
}

/** The members a chunk and a range reply share, plus the window's raw bytes. */
export function bundleWindow(
  buildId: string,
  files: Record<string, Uint8Array>,
  params: unknown,
  windowBytes: number
) {
  const boxed: Record<string, unknown> = Object(params)
  const path = String(boxed.path)
  const offset = Number(boxed.offset)
  const content = files[path]!
  const slice = content.subarray(offset, offset + windowBytes)
  const header = {
    buildId,
    path,
    offset,
    assetByteLength: content.byteLength,
    sha256: sha256Hex(content),
    eof: offset + slice.byteLength >= content.byteLength
  }
  return { header, slice }
}

/** The refusal a caller records, read off the rejection rather than its prose. */
export async function refusalOf(failed: Promise<unknown>): Promise<string | null> {
  const error = await failed.then(
    () => null,
    (thrown: unknown) => thrown
  )
  return error instanceof MobileWebBundleFetchError ? error.refusal : null
}
