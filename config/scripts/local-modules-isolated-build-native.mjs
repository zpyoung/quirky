// Rebuilds the native helpers and addons an overlay touches inside the materialized source, using
// the repo's own build scripts, then proves the results are valid arm64 code with the entitlements
// the baseline expects. The installed signed bundle is never read for writing or modified.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { IsolatedBuildRefusal } from './local-modules-isolated-build-refusal.mjs'

const NATIVE_PREFIX = 'native/'
const BUILD_FAILURE_CODE = 4
const ELECTRON_HEADERS_URL = 'https://electronjs.org/headers'
const RUST_SCRIPT = 'build-rust-helpers-macos.mjs'
const TOOLCHAIN_REMEDY = {
  clang: 'Install the Xcode command line tools with "xcode-select --install".',
  swift: 'Install Xcode or the Swift toolchain, then run "xcode-select --install".',
  cargo:
    'Install Rust with rustup (https://rustup.rs); native/rust-toolchain.toml pins the version.'
}

const NATIVE_TARGETS = {
  'macos-history-swipe': {
    kind: 'addon',
    toolchain: 'clang',
    addon: 'quirky_history_swipe.node',
    artifact: 'out/native/quirky_history_swipe.node',
    entitlements: null
  },
  'macos-shipit-scheduling': {
    kind: 'addon',
    toolchain: 'clang',
    addon: 'quirky_shipit_scheduling.node',
    artifact: 'out/native/quirky_shipit_scheduling.node',
    entitlements: null
  },
  'computer-use-macos': {
    kind: 'script',
    toolchain: 'swift',
    script: 'build-computer-macos.mjs',
    artifact: 'native/computer-use-macos/.build/release/Quirky Computer Use.app',
    entitlements: 'resources/build/entitlements.computer-use.mac.plist',
    // the script would otherwise pick a keychain identity
    env: { QUIRKY_COMPUTER_MACOS_SIGN_IDENTITY: '-' }
  },
  'keyboard-layout-macos': {
    kind: 'script',
    toolchain: 'swift',
    script: 'build-keyboard-layout-macos.mjs',
    artifact: 'native/keyboard-layout-macos/.build/release/quirky-keyboard-layout',
    entitlements: null
  },
  'notification-status-macos': {
    kind: 'script',
    toolchain: 'swift',
    script: 'build-notification-status-macos.mjs',
    artifact: 'native/notification-status-macos/.build/release/quirky-notification-status',
    entitlements: null,
    bundleIdArgs: true
  },
  'socket-owner-macos': {
    kind: 'script',
    toolchain: 'swift',
    script: 'build-socket-owner-macos.mjs',
    artifact: 'native/socket-owner-macos/.build/release/quirky-socket-owner',
    entitlements: null
  },
  'quirky-sidecar': {
    kind: 'script',
    toolchain: 'cargo',
    script: RUST_SCRIPT,
    artifact: 'native/quirky-sidecar/.build/darwin-arm64/quirky-sidecar',
    entitlements: null
  },
  'quirky-terminal-host': {
    kind: 'script',
    toolchain: 'cargo',
    script: RUST_SCRIPT,
    artifact: 'native/quirky-terminal-host/.build/darwin-arm64/quirky-terminal-host',
    entitlements: null
  }
}
const RUST_TARGETS = ['quirky-sidecar', 'quirky-terminal-host']

function refuse(message, exitCode = BUILD_FAILURE_CODE) {
  return new IsolatedBuildRefusal(`${message} Nothing was changed in the installed app.`, exitCode)
}

/**
 * The native targets to rebuild: every one an overlay file lives under, or all of them with
 * `all`. Refuses a native path with no known build recipe instead of silently skipping it.
 */
export function selectNativeTargets(overlayIds, all = false) {
  const names = new Set(all ? Object.keys(NATIVE_TARGETS) : [])
  for (const id of overlayIds) {
    if (!id.startsWith(NATIVE_PREFIX)) {
      continue
    }
    const [dir] = id.slice(NATIVE_PREFIX.length).split('/')
    if (dir === 'rust-toolchain.toml') {
      RUST_TARGETS.forEach((name) => names.add(name))
    } else if (Object.hasOwn(NATIVE_TARGETS, dir)) {
      names.add(dir)
    } else {
      throw new IsolatedBuildRefusal(
        `Overlay ${id} is under native/ but has no isolated rebuild recipe. Build it with the packaged workflow instead.`,
        3
      )
    }
  }
  return [...names]
}

/** Entitlement key/values of a flat plist as a sorted JSON string; absent or empty dicts compare equal. */
export function normalizeEntitlements(xml) {
  const entries = []
  const pattern =
    /<key>([^<]*)<\/key>\s*(<true\/>|<false\/>|<string>[^<]*<\/string>|<integer>[^<]*<\/integer>)/gu
  for (const [, key, value] of xml.matchAll(pattern)) {
    entries.push([key.trim(), value])
  }
  return JSON.stringify(entries.sort(([left], [right]) => (left < right ? -1 : 1)))
}

function nodeEnv(env) {
  return process.versions.electron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env
}

function withCargoPath(env) {
  const cargoBin = path.join(env.CARGO_HOME ?? path.join(env.HOME ?? '', '.cargo'), 'bin')
  return { ...env, PATH: [cargoBin, env.PATH].filter(Boolean).join(path.delimiter) }
}

async function requireToolchains(names, { exec, env, cwd }) {
  const needed = new Set(names.map((name) => NATIVE_TARGETS[name].toolchain))
  for (const toolchain of needed) {
    const probe =
      toolchain === 'cargo'
        ? ['cargo', ['--version'], withCargoPath(env)]
        : ['/usr/bin/xcrun', ['--find', toolchain === 'swift' ? 'swiftc' : 'clang'], env]
    try {
      await exec(probe[0], probe[1], { cwd, env: probe[2] })
    } catch {
      throw refuse(`The ${toolchain} toolchain is not installed. ${TOOLCHAIN_REMEDY[toolchain]}`)
    }
  }
}

function readElectronVersion(baseline) {
  try {
    const { version } = JSON.parse(
      readFileSync(path.join(baseline, 'node_modules', 'electron', 'package.json'), 'utf8')
    )
    if (typeof version === 'string' && version.length > 0) {
      return version
    }
  } catch {}
  throw refuse(
    'The baseline has no installed Electron, so the native ABI cannot be matched. Run pnpm install in the baseline.'
  )
}

/**
 * Runs the repo's addon builder from the materialized source against the baseline's Electron
 * headers. The builder is a fixed path inside that source, never a caller-supplied module.
 */
function buildAddonInSource({ sourceDir, target, electronVersion }) {
  const scriptsDir = path.join(sourceDir, 'config', 'scripts')
  const { buildMacNativeAddon } = createRequire(path.join(scriptsDir, 'x.cjs'))(
    './macos-native-addon.cjs'
  )
  const overrides = {
    npm_config_target: electronVersion,
    npm_config_disturl: ELECTRON_HEADERS_URL,
    npm_config_arch: 'arm64'
  }
  const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]))
  Object.assign(process.env, overrides)
  try {
    const resourcesDir = path.join(sourceDir, path.dirname(target.artifact))
    buildMacNativeAddon(resourcesDir, target.nativeDir, target.addon)
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

function executablesOf(artifact) {
  if (!statSync(artifact).isDirectory()) {
    return [artifact]
  }
  const macOsDir = path.join(artifact, 'Contents', 'MacOS')
  return readdirSync(macOsDir).map((name) => path.join(macOsDir, name))
}

async function verifyArtifact({ name, target, sourceDir, baseline, exec, env }) {
  const artifact = path.join(sourceDir, target.artifact)
  if (!existsSync(artifact)) {
    throw refuse(`Building native/${name} finished without producing ${target.artifact}.`)
  }
  const isBundle = statSync(artifact).isDirectory()
  const expected = target.entitlements
    ? normalizeEntitlements(readFileSync(path.join(baseline, target.entitlements), 'utf8'))
    : normalizeEntitlements('')
  const executables = executablesOf(artifact)
  for (const executable of executables) {
    const archs = (await exec('/usr/bin/lipo', ['-archs', executable], { env })).trim()
    if (archs !== 'arm64') {
      throw refuse(`native/${name} built ${archs || 'no architecture'}, expected only arm64.`)
    }
  }
  // the app bundle script already sealed itself; bare binaries get the repo's ad-hoc helper signing
  if (!isBundle) {
    const entitlementArgs = target.entitlements
      ? ['--entitlements', path.join(baseline, target.entitlements)]
      : []
    await exec('codesign', ['--force', '--sign', '-', ...entitlementArgs, artifact], { env })
  }
  try {
    await exec('codesign', ['--verify', '--deep', '--strict', artifact], { env })
  } catch (error) {
    throw refuse(
      `native/${name} failed codesign verification: ${error instanceof Error ? error.message : error}.`
    )
  }
  for (const executable of executables) {
    const actual = normalizeEntitlements(
      await exec('codesign', ['-d', '--entitlements', ':-', executable], { env })
    )
    if (actual !== expected) {
      throw refuse(
        `Entitlements of ${path.relative(sourceDir, executable)} differ from ${target.entitlements ?? 'the baseline (none expected)'}.`
      )
    }
  }
  return {
    name,
    artifact: target.artifact,
    sha256: createHash('sha256').update(readFileSync(executables[0])).digest('hex'),
    entitlements: 'match'
  }
}

/**
 * Rebuilds the native targets the overlay touches (or all with `options.native`) in `sourceDir`
 * for this arm64 host and the baseline's Electron ABI, then verifies signatures and entitlements.
 * Returns a record for the build report, or undefined when no native target is involved.
 */
export async function rebuildNativeTargets({
  options,
  overlays,
  baseline,
  sourceDir,
  env,
  bundleId,
  report,
  run,
  exec,
  platform = process.platform,
  arch = process.arch,
  buildAddon = buildAddonInSource
}) {
  const names = selectNativeTargets(
    overlays.map(({ id }) => id),
    options.native === true
  )
  if (names.length === 0) {
    return undefined
  }
  if (platform !== 'darwin' || arch !== 'arm64') {
    throw refuse('Native targets can only be rebuilt on an Apple silicon Mac.')
  }
  await requireToolchains(names, { exec, env, cwd: sourceDir })
  const electronVersion = names.some((name) => NATIVE_TARGETS[name].kind === 'addon')
    ? readElectronVersion(baseline)
    : null
  const scripts = new Map()
  for (const name of names) {
    const target = { ...NATIVE_TARGETS[name], nativeDir: name }
    rmSync(path.join(sourceDir, target.artifact), { recursive: true, force: true })
    report(
      `rebuilding native/${name} for arm64${electronVersion ? ` (Electron ${electronVersion})` : ''}`
    )
    if (target.kind === 'addon') {
      buildAddon({ sourceDir, target, electronVersion })
    } else if (!scripts.has(target.script)) {
      const args = [
        path.join('config', 'scripts', target.script),
        ...(target.bundleIdArgs ? ['--bundle-id', bundleId] : [])
      ]
      scripts.set(target.script, { args, env: { ...env, ...target.env } })
    }
  }
  for (const [script, { args, env: scriptEnv }] of scripts) {
    const buildEnv = script === RUST_SCRIPT ? withCargoPath(scriptEnv) : scriptEnv
    const code = await run(process.execPath, args, {
      cwd: sourceDir,
      env: nodeEnv(buildEnv),
      report
    })
    if (code !== 0) {
      throw refuse(`The native build step "node ${args.join(' ')}" failed with exit code ${code}.`)
    }
  }
  const targets = []
  for (const name of names) {
    targets.push(
      await verifyArtifact({ name, target: NATIVE_TARGETS[name], sourceDir, baseline, exec, env })
    )
  }
  return { arch: 'arm64', electronVersion, targets }
}
