const { spawnSync } = require('node:child_process')
const { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { macCommandPrefixForArch } = require('./verify-packaged-daemon-entry.cjs')

/** Where a Rust helper ships inside `Quirky.app/Contents/Resources`. */
function packagedRustHelperPath(resourcesDir, crateName) {
  return join(resourcesDir, 'bin', crateName)
}

/**
 * Runs `<binary> --version` (signed, so hardened runtime is exercised) and checks the banner.
 * A slice this host cannot run is skipped unless `required`.
 */
function verifyPackagedRustHelperRuns(binaryPath, crateName, { arch, required, run = spawnSync }) {
  const prefix = macCommandPrefixForArch(arch, run)
  if (!prefix) {
    const message = `${crateName} smoke check on ${arch} cannot run on this ${process.arch} host`
    if (required) {
      throw new Error(`[packaged-rust-helpers] ${message}`)
    }
    console.log(`[packaged-rust-helpers] skipped ${message}`)
    return
  }
  const [command, ...args] = [...prefix, binaryPath, '--version']
  const result = run(command, args, { encoding: 'utf8', timeout: 30_000 })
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
  console.log(`[packaged-rust-helpers] OK — darwin/${arch} ${stdout}`)
}

/**
 * Builds the Rust helpers for `arch`, copies them into `Resources/bin`, signs and smoke-tests them.
 * Throws when a required helper is missing; an optional one that fails to build is left out.
 */
async function packageMacRustHelpers(resourcesDir, { arch, required, signBinary }) {
  const { RUST_HELPERS, buildRustHelper } = await import(
    pathToFileURL(resolve(__dirname, 'build-rust-helpers-macos.mjs')).href
  )
  for (const helper of Object.values(RUST_HELPERS)) {
    const destination = packagedRustHelperPath(resourcesDir, helper.crateName)
    rmSync(destination, { force: true })
    const built = buildRustHelper(helper, arch)
    if (!built) {
      continue
    }
    mkdirSync(join(resourcesDir, 'bin'), { recursive: true })
    copyFileSync(built, destination)
    chmodSync(destination, 0o755)
    await signBinary(destination, helper.crateName)
    verifyPackagedRustHelperRuns(destination, helper.crateName, { arch, required })
  }
  const terminalHost = packagedRustHelperPath(resourcesDir, RUST_HELPERS.terminalHost.crateName)
  if (!existsSync(terminalHost)) {
    throw new Error(`Missing required packaged binary: ${terminalHost}`)
  }
}

module.exports = {
  packageMacRustHelpers,
  packagedRustHelperPath,
  verifyPackagedRustHelperRuns
}
