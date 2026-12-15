const { execFileSync } = require('node:child_process')
const { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { assertAppleSiliconHost, assertMacArm64Binary } = require('./macos-arm64.cjs')

function buildMacNativeAddon(resourcesDir, nativeDir, addonName) {
  assertAppleSiliconHost()
  const root = resolve(__dirname, '../..')
  const workDir = mkdtempSync(join(tmpdir(), `quirky-${nativeDir}-`))
  try {
    cpSync(join(root, 'native', nativeDir), workDir, { recursive: true })
    execFileSync(
      process.execPath,
      [require.resolve('node-gyp/bin/node-gyp.js'), 'rebuild', '--arch=arm64'],
      { cwd: workDir, stdio: 'inherit' }
    )
    const built = join(workDir, 'build/Release', addonName)
    assertMacArm64Binary(built)
    mkdirSync(resourcesDir, { recursive: true })
    const target = join(resourcesDir, addonName)
    copyFileSync(built, target)
    return target
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

module.exports = { buildMacNativeAddon }
