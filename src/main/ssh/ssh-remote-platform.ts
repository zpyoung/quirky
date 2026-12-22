import type { RemoteBundlePlatform } from '../../shared/remote-bundle-artifacts'
import { QuirkydHostUnsupportedError } from '../quirkyd/quirkyd-host-unavailable'

export class SshMacArchitectureUnsupportedError extends QuirkydHostUnsupportedError {
  constructor() {
    super(
      'Quirky’s server requires an Apple silicon Mac. If this Mac has Apple silicon, reconnect using a native arm64 SSH shell.'
    )
  }
}

/** The platforms Quirky can run its server on over SSH. */
export type RemoteHostPlatformId = RemoteBundlePlatform

const PLATFORM_INFO = {
  'linux-x64': {
    relayPlatform: 'linux-x64',
    os: 'linux',
    arch: 'x64'
  },
  'linux-arm64': {
    relayPlatform: 'linux-arm64',
    os: 'linux',
    arch: 'arm64'
  },
  'darwin-arm64': {
    relayPlatform: 'darwin-arm64',
    os: 'darwin',
    arch: 'arm64'
  }
} as const satisfies Record<
  RemoteHostPlatformId,
  {
    relayPlatform: RemoteHostPlatformId
    os: 'linux' | 'darwin'
    arch: 'x64' | 'arm64'
  }
>

export type RemoteHostPlatform = (typeof PLATFORM_INFO)[RemoteHostPlatformId]

export function getRemoteHostPlatform(platform: RemoteHostPlatformId): RemoteHostPlatform {
  return PLATFORM_INFO[platform]
}

export function assertSafeRemotePathSegment(segment: string): void {
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    segment.includes('/') ||
    segment.includes('\0')
  ) {
    throw new Error(`Unsafe remote path segment: ${JSON.stringify(segment)}`)
  }
}

export function normalizeRemoteHome(rawHome: string): string {
  return rawHome.trim()
}

function hasUnsafeRemotePathChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code === 0 || code === 10 || code === 13) {
      return true
    }
  }
  return false
}

export function validateRemoteHome(home: string): boolean {
  if (!home || hasUnsafeRemotePathChar(home)) {
    return false
  }
  return home.startsWith('/')
}

export function joinRemotePath(...segments: string[]): string {
  const cleaned = segments.filter(Boolean)
  if (cleaned.length === 0) {
    return ''
  }
  const [first, ...rest] = cleaned
  return rest.reduce((acc, segment) => {
    const left = acc.replace(/\/+$/, '')
    const right = segment.replace(/^\/+/, '')
    return `${left}/${right}`
  }, first)
}

export function remoteBasename(path: string): string {
  return path.split('/').findLast(Boolean) ?? ''
}

export function remoteDirname(path: string): string {
  const parts = path.split('/')
  parts.pop()
  const joined = parts.join('/')
  return joined || '/'
}
