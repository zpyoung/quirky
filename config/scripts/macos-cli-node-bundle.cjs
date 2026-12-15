const { execFileSync } = require('node:child_process')
const { cpSync, mkdirSync, writeFileSync } = require('node:fs')
const { dirname, join, resolve } = require('node:path')
const { assertAppleSiliconHost, assertMacArm64Binary } = require('./macos-arm64.cjs')
const { giveMacExecutableUniqueUuid } = require('./macos-executable-uuid.cjs')

const helperName = 'Quirky CLI Node'
const macCliNodeSignIgnore = `/Contents/Helpers/${helperName}\\.app(/|$)`

async function packageMacCliNode({ resourcesDir, appId, version, signCode }) {
  assertAppleSiliconHost()
  const { ensurePinnedNodeExecutable } = await import('./pinned-node-downloads.mjs')
  const { NODE_RUNTIME_DARWIN_MINIMUM_OS } = require('../../src/shared/node-runtime-pin.ts')
  const node = await ensurePinnedNodeExecutable({ target: 'darwin-arm64' })
  assertMacArm64Binary(node)
  const helper = join(resourcesDir, '..', 'Helpers', `${helperName}.app`)
  const contents = join(helper, 'Contents')
  const executable = join(contents, 'MacOS', 'quirky-cli-node')
  const identifier = `${appId}.cli-node`
  mkdirSync(dirname(executable), { recursive: true })
  const helperResources = join(contents, 'Resources')
  mkdirSync(helperResources, { recursive: true })
  writeFileSync(
    join(helperResources, 'minimum-system-version'),
    `${NODE_RUNTIME_DARWIN_MINIMUM_OS}\n`
  )
  cpSync(node, executable)
  giveMacExecutableUniqueUuid(executable, identifier)
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(contents, 'Info.plist'), '-'], {
    input: JSON.stringify({
      CFBundleExecutable: 'quirky-cli-node',
      CFBundleIdentifier: identifier,
      CFBundleName: helperName,
      CFBundlePackageType: 'APPL',
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
      LSBackgroundOnly: true,
      LSMinimumSystemVersion: NODE_RUNTIME_DARWIN_MINIMUM_OS
    })
  })
  await signCode(
    helper,
    resolve(__dirname, '../../resources/build/entitlements.mac-cli-node.plist')
  )
  const actual = execFileSync(join(resourcesDir, 'bin', 'quirky'), ['--version'], {
    encoding: 'utf8',
    timeout: 15_000
  }).trim()
  if (actual !== version) {
    throw new Error(`Packaged Mac CLI reported version ${actual}, expected ${version}`)
  }
}

module.exports = { macCliNodeSignIgnore, packageMacCliNode }
