const { spawnSync } = require('node:child_process')
const { chmodSync, copyFileSync, mkdirSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

/** Runs the signed binary so the check exercises hardened runtime. */
function verifyPackagedRustHelperRuns(binaryPath, crateName) {
  const result = spawnSync(binaryPath, ['--version'], { encoding: 'utf8', timeout: 30_000 })
  if (result.error) {
    throw new Error(
      `[packaged-rust-helpers] could not launch ${binaryPath}: ${result.error.message}`
    )
  }
  const stdout = (result.stdout || '').trim()
  if (result.status !== 0 || !new RegExp(`^${crateName} \\d+\\.\\d+\\.\\d+`).test(stdout)) {
    const stderr = (result.stderr || '').trim()
    throw new Error(
      `[packaged-rust-helpers] ${binaryPath} --version exited ${result.status ?? 'null'} with ${JSON.stringify(stdout)}${stderr ? `: ${stderr}` : ''}`
    )
  }
  console.log(`[packaged-rust-helpers] OK — darwin/arm64 ${stdout}`)
}

/**
 * Builds, signs and smoke-tests the Rust helpers in `Resources/bin`.
 * Throws when a required helper fails to build; an optional one is left out.
 */
async function packageMacRustHelpers(resourcesDir, { signBinary }) {
  const { RUST_HELPERS, buildRustHelper } = await import(
    pathToFileURL(resolve(__dirname, 'build-rust-helpers-macos.mjs')).href
  )
  const binDir = join(resourcesDir, 'bin')
  for (const helper of Object.values(RUST_HELPERS)) {
    const built = buildRustHelper(helper)
    const destination = join(binDir, helper.crateName)
    rmSync(destination, { force: true })
    if (!built) {
      continue
    }
    mkdirSync(binDir, { recursive: true })
    copyFileSync(built, destination)
    chmodSync(destination, 0o755)
    await signBinary(destination, helper.crateName)
    verifyPackagedRustHelperRuns(destination, helper.crateName)
  }
}

module.exports = { packageMacRustHelpers }
