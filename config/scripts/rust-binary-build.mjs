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

const repoRoot = resolve(import.meta.dirname, '../..')

export const MACOS_DEPLOYMENT_TARGET = '13.4'

const DARWIN_TARGETS = { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' }
const LIPO_ARCHS = { arm64: 'arm64', x64: 'x86_64' }

/**
 * `baseEnv` with rustup's `$CARGO_HOME/bin` (default `~/.cargo/bin`) first on PATH when it has a cargo,
 * so a Homebrew Rust for another host architecture earlier on PATH never builds the helpers.
 */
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

function cargoRustflagsTag(targetTriple) {
  const targetEnvKey = `CARGO_TARGET_${targetTriple.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_RUSTFLAGS`
  return [
    `:rustflags=${process.env.RUSTFLAGS ?? ''}`,
    `:encoded=${process.env.CARGO_ENCODED_RUSTFLAGS ?? ''}`,
    `:targetflags=${process.env[targetEnvKey] ?? ''}`
  ].join('')
}

/** Content hash of everything that shapes the binary, so a stale `.build` copy is never reused. */
export function rustBinaryFingerprint({ crateName, wrapperScript }, arch, root = repoRoot) {
  const targetTriple = DARWIN_TARGETS[arch]
  const hash = createHash('sha256').update(
    `darwin:${arch}:${targetTriple}:macos=${MACOS_DEPLOYMENT_TARGET}${cargoRustflagsTag(targetTriple)}`
  )
  const crateFiles = [`native/${crateName}/Cargo.toml`, `native/${crateName}/Cargo.lock`]
  const rustSources = collectRustSourceFiles(join(root, 'native', crateName, 'src')).map(
    (rel) => `native/${crateName}/src/${rel}`
  )
  for (const file of [...crateFiles, wrapperScript, ...SHARED_FINGERPRINT_FILES, ...rustSources]) {
    hash
      .update('\0')
      .update(file)
      .update('\0')
      .update(readFileSync(join(root, file)))
  }
  return hash.digest('hex')
}

function verifyBuiltRustBinary(crateName, filePath, arch) {
  const result = spawnSync('/usr/bin/lipo', ['-archs', filePath], { encoding: 'utf8' })
  const archs = result.status === 0 ? result.stdout.trim().split(/\s+/) : []
  if (archs.length !== 1 || archs[0] !== LIPO_ARCHS[arch]) {
    throw new Error(
      `${crateName} at ${filePath} has architectures [${archs.join(', ')}], expected ${LIPO_ARCHS[arch]}`
    )
  }
}

/**
 * Makes sure the rustup toolchain that `cwd` resolves has the standard library for `target`.
 * Returns false when rustup is unavailable or the install fails, so cargo reports the real error.
 */
export function ensureRustupTarget(
  target,
  { cwd, env = rustToolchainEnv(), spawn = spawnSync } = {}
) {
  const installed = spawn('rustup', ['target', 'list', '--installed'], {
    cwd,
    env,
    encoding: 'utf8'
  })
  if (installed.status !== 0) {
    return false
  }
  if (
    installed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .includes(target)
  ) {
    return true
  }
  return spawn('rustup', ['target', 'add', target], { cwd, env, stdio: 'inherit' }).status === 0
}

/** Explains why rustc cannot build `target`, or returns null when its standard library is installed. */
function findMissingTargetStd(target, cwd, env) {
  const rustc = env.RUSTC || 'rustc'
  const libdir = spawnSync(rustc, ['--print', 'target-libdir', '--target', target], {
    cwd,
    env,
    encoding: 'utf8'
  })
  if (libdir.status === 0 && existsSync(libdir.stdout.trim())) {
    return null
  }
  const host = /^host: (.+)$/m.exec(
    spawnSync(rustc, ['-vV'], { cwd, env, encoding: 'utf8' }).stdout ?? ''
  )
  return `${rustc} (host ${host?.[1] ?? 'unknown'}) has no standard library for ${target}; install it with \`rustup target add ${target}\` or put a toolchain that has it first on PATH`
}

/**
 * Builds a release macOS binary for `arch` from `native/<crateName>` and copies it to `output`.
 * A `<output>.sha256` stamp records the inputs, so an unchanged rebuild spawns no cargo.
 * Returns the output path, or null when `optional` is set and cargo is missing or fails.
 */
export function buildRustBinary(spec, output, arch = process.arch, { optional = false } = {}) {
  const { crateName, fallbackLabel } = spec
  const targetTriple = DARWIN_TARGETS[arch]
  if (!targetTriple) {
    throw new Error(`Unsupported ${crateName} macOS architecture: ${arch}`)
  }
  const crateRoot = join(repoRoot, 'native', crateName)
  const stamp = `${output}.sha256`
  mkdirSync(dirname(output), { recursive: true })

  const fingerprint = rustBinaryFingerprint(spec, arch)
  const stampRecord = () =>
    `${targetTriple}:${fingerprint}:${createHash('sha256').update(readFileSync(output)).digest('hex')}`
  if (existsSync(output) && existsSync(stamp)) {
    try {
      if (readFileSync(stamp, 'utf8').trim() === stampRecord()) {
        chmodSync(output, 0o755)
        verifyBuiltRustBinary(crateName, output, arch)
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

  const toolchainEnv = rustToolchainEnv()
  if (
    spawnSync('cargo', ['--version'], { cwd: crateRoot, env: toolchainEnv, stdio: 'ignore' })
      .status !== 0
  ) {
    return skipOrThrow(`cargo is required to build native/${crateName}`)
  }
  // Why always pass --target: the arm64 runner packages x64 slices too, and rustup ships only the host std.
  ensureRustupTarget(targetTriple, { cwd: crateRoot, env: toolchainEnv })
  const missingStd = findMissingTargetStd(targetTriple, crateRoot, toolchainEnv)
  if (missingStd) {
    return skipOrThrow(missingStd)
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
      targetTriple
    ],
    {
      cwd: crateRoot,
      env: { ...toolchainEnv, MACOSX_DEPLOYMENT_TARGET: MACOS_DEPLOYMENT_TARGET },
      stdio: 'inherit'
    }
  )
  if (result.status !== 0) {
    return skipOrThrow(`${crateName} cargo build failed with status ${result.status ?? 1}`)
  }

  const builtPath = join(targetDir, targetTriple, 'release', crateName)
  verifyBuiltRustBinary(crateName, builtPath, arch)
  removeOwnedOutput()
  copyFileSync(builtPath, output)
  chmodSync(output, 0o755)
  writeFileSync(stamp, stampRecord())
  return output
}
