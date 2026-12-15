import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { assertAppleSiliconHost, assertMacArm64Binary } from './macos-arm64.cjs'

const repoRoot = resolve(import.meta.dirname, '../..')
const RUST_TARGET = 'aarch64-apple-darwin'
const MACOS_DEPLOYMENT_TARGET = '13.4'

// Prefer rustup so native/rust-toolchain.toml selects the pinned toolchain.
export function rustToolchainEnv(baseEnv = process.env) {
  const cargoBin = join(baseEnv.CARGO_HOME || join(homedir(), '.cargo'), 'bin')
  if (!existsSync(join(cargoBin, 'cargo'))) {
    return baseEnv
  }
  return { ...baseEnv, PATH: [cargoBin, baseEnv.PATH].filter(Boolean).join(delimiter) }
}

const SHARED_FINGERPRINT_FILES = [
  'config/scripts/rust-binary-build.mjs',
  'native/rust-toolchain.toml'
]

function collectRustSourceFiles(dir, prefix = '') {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  )) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      files.push(...collectRustSourceFiles(join(dir, entry.name), rel))
    } else if (entry.isFile() && entry.name.endsWith('.rs')) {
      files.push(rel)
    }
  }
  return files
}

/** Content hash of the inputs that determine the cached binary. */
function rustBinaryFingerprint({ crateName, wrapperScript }) {
  const rustflags = [
    process.env.RUSTFLAGS ?? '',
    process.env.CARGO_ENCODED_RUSTFLAGS ?? '',
    process.env.CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS ?? ''
  ].join('\0')
  const hash = createHash('sha256').update(
    `${RUST_TARGET}:${MACOS_DEPLOYMENT_TARGET}\0${rustflags}`
  )
  const crateFiles = [`native/${crateName}/Cargo.toml`, `native/${crateName}/Cargo.lock`]
  const rustSources = collectRustSourceFiles(join(repoRoot, 'native', crateName, 'src')).map(
    (rel) => `native/${crateName}/src/${rel}`
  )
  for (const file of [...crateFiles, wrapperScript, ...SHARED_FINGERPRINT_FILES, ...rustSources]) {
    hash
      .update('\0')
      .update(file)
      .update('\0')
      .update(readFileSync(join(repoRoot, file)))
  }
  return hash.digest('hex')
}

/**
 * Builds an arm64 macOS binary from `native/<crateName>` and copies it to `output`.
 * A `<output>.sha256` stamp records the inputs, so an unchanged rebuild spawns no cargo.
 * Returns the output path, or null when an optional helper cannot build.
 */
export function buildRustBinary(spec, output) {
  assertAppleSiliconHost()
  const { crateName, fallbackLabel, optional } = spec
  const crateRoot = join(repoRoot, 'native', crateName)
  const stamp = `${output}.sha256`
  mkdirSync(dirname(output), { recursive: true })

  const fingerprint = rustBinaryFingerprint(spec)
  const stampRecord = () =>
    `${RUST_TARGET}:${fingerprint}:${createHash('sha256').update(readFileSync(output)).digest('hex')}`
  if (existsSync(output) && existsSync(stamp)) {
    try {
      if (readFileSync(stamp, 'utf8').trim() === stampRecord()) {
        chmodSync(output, 0o755)
        assertMacArm64Binary(output)
        return output
      }
    } catch {
      // A corrupt cached binary or stamp falls through to a rebuild.
    }
  }

  const removeOwnedOutput = () => {
    rmSync(output, { force: true })
    rmSync(stamp, { force: true })
  }
  const skipOrThrow = (message) => {
    if (!optional) {
      throw new Error(message)
    }
    removeOwnedOutput()
    console.warn(`[native-build] ${message}; falling back to ${fallbackLabel}`)
    return null
  }

  const targetDir = join(crateRoot, 'target')
  const result = spawnSync(
    'cargo',
    [
      'build',
      '--release',
      '--locked',
      '--manifest-path',
      join(crateRoot, 'Cargo.toml'),
      '--target-dir',
      targetDir,
      '--target',
      RUST_TARGET
    ],
    {
      cwd: crateRoot,
      env: { ...rustToolchainEnv(), MACOSX_DEPLOYMENT_TARGET: MACOS_DEPLOYMENT_TARGET },
      stdio: 'inherit'
    }
  )
  if (result.error?.code === 'ENOENT') {
    return skipOrThrow(`cargo is required to build native/${crateName}`)
  }
  if (result.status !== 0) {
    return skipOrThrow(
      `${crateName} cargo build failed: ${result.error?.message ?? `status ${result.status ?? 1}`}`
    )
  }

  const builtPath = join(targetDir, RUST_TARGET, 'release', crateName)
  assertMacArm64Binary(builtPath)
  removeOwnedOutput()
  copyFileSync(builtPath, output)
  chmodSync(output, 0o755)
  writeFileSync(stamp, stampRecord())
  return output
}
