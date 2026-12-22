const { chmodSync, existsSync } = require('node:fs')
const { join } = require('node:path')

// Why every relay platform in every artifact: SSH deploys upload the remote host's rg from the
// local bundle.
const BUNDLED_RIPGREP_PLATFORMS = ['linux-x64', 'linux-arm64', 'darwin-arm64']
const RIPGREP_PACKAGE_BIN_DIR = 'node_modules/@vscode/ripgrep-universal/bin'
const RIPGREP_RESOURCE_DIR = 'ripgrep'

const bundledRipgrepExtraResources = [
  {
    from: RIPGREP_PACKAGE_BIN_DIR,
    to: RIPGREP_RESOURCE_DIR,
    filter: BUNDLED_RIPGREP_PLATFORMS.map((platform) => `${platform}/**`)
  },
  // Why: the binaries statically link PCRE2, and on Linux musl, jemalloc and LLVM libunwind --
  // all of which require their notice on binary redistribution. Whole dir, so notices can be added.
  { from: 'resources/licenses/ripgrep', to: `${RIPGREP_RESOURCE_DIR}/licenses` }
]

// Why: codesign would try to sign the Linux builds; they are inert data on macOS.
const bundledRipgrepMacSignIgnore = ['/ripgrep/linux-']

// Why: electron-builder only warns on a missing extraResources source.
function assertBundledRipgrepInstalled(projectDir = join(__dirname, '..')) {
  const missing = BUNDLED_RIPGREP_PLATFORMS.filter(
    (platform) => !existsSync(join(projectDir, RIPGREP_PACKAGE_BIN_DIR, platform, 'rg'))
  )
  if (missing.length > 0) {
    throw new Error(
      `@vscode/ripgrep-universal is missing binaries for ${missing.join(', ')}; run pnpm install.`
    )
  }
}

function finalizePackagedRipgrep(resourcesDir) {
  for (const platform of BUNDLED_RIPGREP_PLATFORMS) {
    const binaryPath = join(resourcesDir, RIPGREP_RESOURCE_DIR, platform, 'rg')
    if (!existsSync(binaryPath)) {
      throw new Error(`Packaged app is missing bundled ripgrep: ${binaryPath}`)
    }
    // Why: the upstream tarball's exec bits are not guaranteed after copying.
    chmodSync(binaryPath, 0o755)
  }
}

module.exports = {
  BUNDLED_RIPGREP_PLATFORMS,
  RIPGREP_PACKAGE_BIN_DIR,
  RIPGREP_RESOURCE_DIR,
  assertBundledRipgrepInstalled,
  bundledRipgrepExtraResources,
  bundledRipgrepMacSignIgnore,
  finalizePackagedRipgrep
}
