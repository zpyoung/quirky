/**
 * The one Node runtime Quirky runs outside Electron (docs/reference/node-runtime-design.html, D1).
 *
 * Keep this file erasable-only TypeScript — build scripts import it directly under Node's
 * type stripping, which rejects enums, namespaces and parameter properties.
 */

export const SERVER_TARGETS = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64-glibc',
  'linux-x64-glibc',
  'linux-arm64-musl',
  'linux-x64-musl',
  'win32-arm64',
  'win32-x64'
] as const

export type ServerTarget = (typeof SERVER_TARGETS)[number]

// Opt-in runtimes outside the default set: the unofficial glibc 2.17 x64 build (design D6 rung B).
export const COMPAT_SERVER_TARGETS = ['linux-x64-glibc217'] as const

export type CompatServerTarget = (typeof COMPAT_SERVER_TARGETS)[number]

export type NodeRuntimeTarget = ServerTarget | CompatServerTarget

/** The default target a compat runtime stands in for: same host, older glibc. */
export const COMPAT_SERVER_TARGET_BASES: Record<CompatServerTarget, ServerTarget> = {
  'linux-x64-glibc217': 'linux-x64-glibc'
}

// Quirky is macOS-only and CI builds no win32 node-pty prebuild, so the template carries no
// Windows slot.
export const QUIRKYD_TEMPLATE_TARGETS: readonly ServerTarget[] = SERVER_TARGETS.filter(
  (target) => !target.startsWith('win32-')
)

export type NodeRuntimePin = {
  version: string
  /** Electron whose embedded Node this pin tracks; the older/newer policy is open (design D1). */
  electron: string
  /** Highest N-API version the runtime supports (NODE_API_SUPPORTED_VERSION_MAX). */
  napi: number
  headers: { file: string; sha256: string }
  /** node.lib per Windows target: node-gyp --nodedir links against it, and the headers tarball omits it. */
  windowsImportLibs: Record<WindowsServerTarget, { file: string; sha256: string }>
}

export type WindowsServerTarget = Extract<ServerTarget, `win32-${string}`>

/** unofficial-builds.nodejs.org publishes no SHASUMS signature, so its hash is trusted at pin time. */
export type NodeRuntimeAssetSource = 'official' | 'unofficial'

export type NodeRuntimeAsset = {
  source: NodeRuntimeAssetSource
  archive: string
  archiveSha256: string
  executableSha256: string
  executableSize: number
}

// @generated-begin by config/scripts/update-node-runtime-pin.mjs
export const NODE_RUNTIME_PIN: NodeRuntimePin = {
  version: '24.23.0',
  electron: '45.6.1',
  napi: 10,
  headers: {
    file: 'node-v24.23.0-headers.tar.gz',
    sha256: '9e81fcb5095901cc019d786c8e7042f7e341937b378cb00f6aaa2d5dc5695d8c'
  },
  windowsImportLibs: {
    'win32-arm64': {
      file: 'win-arm64/node.lib',
      sha256: '2c0c3215d59c09d7c136da4949696dae121a299e9bdfc64cd9130a58610af63d'
    },
    'win32-x64': {
      file: 'win-x64/node.lib',
      sha256: 'a0a84aa03917b578d286010b7521837e9ff1136ffb2e4a406c14316c33fd06f7'
    }
  }
}

export const NODE_RUNTIME_ASSETS: Record<ServerTarget, NodeRuntimeAsset> = {
  'darwin-arm64': {
    source: 'official',
    archive: 'node-v24.23.0-darwin-arm64.tar.gz',
    archiveSha256: 'fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6',
    executableSha256: '894ae01870116658d6b7e55b0af48100b27f2929cd42a9da3b75be23efa7197e',
    executableSize: 122786048
  },
  'darwin-x64': {
    source: 'official',
    archive: 'node-v24.23.0-darwin-x64.tar.gz',
    archiveSha256: 'fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666',
    executableSha256: '7281c6e841c1528b6cb17b0af38f7dde3ebf28ea2f561c11237fb843ac6d7331',
    executableSize: 126180192
  },
  'linux-arm64-glibc': {
    source: 'official',
    archive: 'node-v24.23.0-linux-arm64.tar.gz',
    archiveSha256: 'bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd',
    executableSha256: 'ebaf02f4cae1bc12b64920702fb2eb6691d96345438f4732505d6c0105c52580',
    executableSize: 123451560
  },
  'linux-x64-glibc': {
    source: 'official',
    archive: 'node-v24.23.0-linux-x64.tar.gz',
    archiveSha256: '87245483164e626bcc267117435d5642609c53df37a26cc51d9545cc9956b49a',
    executableSha256: '20cde0b1c49e2e26eb1807a4db216f18b015dd4c94e7a04fcab6b1bbaed35ec7',
    executableSize: 126911176
  },
  'linux-arm64-musl': {
    source: 'unofficial',
    archive: 'node-v24.23.0-linux-arm64-musl.tar.gz',
    archiveSha256: 'e2e982c569bf36632c4ea1588512683479820e85e5bb15918ee1817f269f50e5',
    executableSha256: 'd8e506fdb5a293b5bb5b3a1f2e53dd300de5309c56a9b357fe73e1d66443f701',
    executableSize: 129136888
  },
  'linux-x64-musl': {
    source: 'official',
    archive: 'node-v24.23.0-linux-x64-musl.tar.gz',
    archiveSha256: '28d0aaedbfc74d2ffb543d98d6fe1f012d1ffbe3fa42f96761a566c70f566f80',
    executableSha256: '478f034cb2ef71291ad29b0b165e3eeb059d60ed8e6839d314ef32fc63c51519',
    executableSize: 132503440
  },
  'win32-arm64': {
    source: 'official',
    archive: 'node-v24.23.0-win-arm64.zip',
    archiveSha256: 'aae1d7736df4a9ba8d29aa4e15690b067f3444d19c1988ffddc9edfa7e9fc348',
    executableSha256: 'b0cb4f8d5abca68fcdca28271d3971b0619e7d395e44141b0171149b8d54e77d',
    executableSize: 80474952
  },
  'win32-x64': {
    source: 'official',
    archive: 'node-v24.23.0-win-x64.zip',
    archiveSha256: '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772',
    executableSha256: '1a86b01b32f129527aaf4226c334a8f75a0d318fd021c9f05112f3b8bac08c25',
    executableSize: 91011912
  }
}

export const NODE_RUNTIME_COMPAT_ASSETS: Record<CompatServerTarget, NodeRuntimeAsset> = {
  'linux-x64-glibc217': {
    source: 'unofficial',
    archive: 'node-v24.23.0-linux-x64-glibc-217.tar.gz',
    archiveSha256: '91103dbf06e225e7c185ceed1f5806cdf2bda2ec89c84c45adfacfecbdd55e42',
    executableSha256: 'c64b03ba1698931379750f5180853250bcfe571ccf8ed0b1fda7cb395a3d7f52',
    executableSize: 139800136
  }
}
// @generated-end

/**
 * The pinned darwin Node's `LC_BUILD_VERSION minos`, and so the floor of the macOS terminal host.
 * Packaging fails when a pin bump changes it; below it the desktop forks the daemon instead.
 */
export const NODE_RUNTIME_DARWIN_MINIMUM_OS = '13.5'

export function isCompatServerTarget(target: string): target is CompatServerTarget {
  return COMPAT_SERVER_TARGETS.some((known) => known === target)
}

export function isNodeRuntimeTarget(target: string): target is NodeRuntimeTarget {
  return isCompatServerTarget(target) || SERVER_TARGETS.some((known) => known === target)
}

/** The pinned asset for a known default or compat target. */
export function pinnedNodeRuntimeAsset(target: NodeRuntimeTarget): NodeRuntimeAsset {
  return isCompatServerTarget(target)
    ? NODE_RUNTIME_COMPAT_ASSETS[target]
    : NODE_RUNTIME_ASSETS[target]
}

/** The pinned asset for a default or compat target; undefined for anything else. */
export function nodeRuntimeAsset(target: string): NodeRuntimeAsset | undefined {
  if (isCompatServerTarget(target)) {
    return NODE_RUNTIME_COMPAT_ASSETS[target]
  }
  const server = SERVER_TARGETS.find((known) => known === target)
  return server ? NODE_RUNTIME_ASSETS[server] : undefined
}

const NODE_RUNTIME_BASE_URLS: Record<NodeRuntimeAssetSource, string> = {
  official: 'https://nodejs.org/dist',
  unofficial: 'https://unofficial-builds.nodejs.org/download/release'
}

export function nodeRuntimeReleaseUrl(
  source: NodeRuntimeAssetSource,
  file: string,
  version: string = NODE_RUNTIME_PIN.version
): string {
  return `${NODE_RUNTIME_BASE_URLS[source]}/v${version}/${file}`
}

export function nodeRuntimeHeadersUrl(pin: NodeRuntimePin = NODE_RUNTIME_PIN): string {
  return nodeRuntimeReleaseUrl('official', pin.headers.file, pin.version)
}

export function isWindowsServerTarget(target: string): target is WindowsServerTarget {
  return target === 'win32-x64' || target === 'win32-arm64'
}

/** Archive-relative path of the executable, e.g. node-v24.21.0-linux-x64/bin/node. */
export function nodeRuntimeExecutablePath(target: NodeRuntimeTarget, archive: string): string {
  const topLevel = archive.replace(/\.(?:tar\.gz|tar\.xz|zip)$/, '')
  return target.startsWith('win32-') ? `${topLevel}/node.exe` : `${topLevel}/bin/node`
}
