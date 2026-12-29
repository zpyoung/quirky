#!/usr/bin/env node
// Package the server separately from its compatibility launcher.
import { fork, spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import {
  buildQuirkydEntry,
  buildQuirkydCli,
  buildQuirkydLauncher,
  QUIRKYD_BUNDLE_PLUGINS,
  QUIRKYD_EXTERNAL_MODULES,
  QUIRKYD_COMMONJS_MODULE_OPTIONS,
  QUIRKYD_SERVER_BUILD_TARGET,
  quirkydChildOutputFilename
} from './quirkyd-entry-build.mjs'
import { QUIRKYD_CHILD_ENTRY_POINTS } from './quirkyd-entry-points.mjs'
import { createRequire } from 'node:module'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { smokeProfileStateWorkers } from './profile-state-worker-smoke.mjs'
import { smokeForeignSqliteReaderWorker } from './foreign-sqlite-reader-worker-smoke.mjs'
import { smokeSessionScannerService } from './session-scanner-service-smoke.mjs'
import { materializeWatcherPackage } from './quirkyd-watcher-package.mjs'
import { stageQuirkydLinearSdk } from './quirkyd-linear-sdk-package.mjs'
import { stageQuirkydTypescriptLanguage } from './quirkyd-typescript-language.mjs'
import { stageQuirkydMobileWebBundle } from './quirkyd-mobile-web-bundle.mjs'
import { stageQuirkydBundledPlugins } from './quirkyd-bundled-plugins.mjs'
import {
  QUIRKYD_EMOJI_SHORTCODE_DATASET,
  QUIRKYD_CLI_ENTRY_FILENAME,
  QUIRKYD_CLI_PACKAGE_FILENAME,
  QUIRKYD_LAUNCHER_FILENAME,
  QUIRKYD_SERVER_ENTRY_FILENAME,
  QUIRKYD_NODE_PTY_DIR,
  QUIRKYD_NODE_PTY_JS_ARTIFACTS,
  QUIRKYD_NODE_RUNTIME_MARKER_FILENAME,
  QUIRKYD_PARCEL_WATCHER_ENTRY,
  QUIRKYD_PARCEL_WATCHER_NATIVE,
  QUIRKYD_SERVER_TARGET_FILENAME,
  QUIRKYD_VERSION_FILENAME,
  quirkydNodePtySlotFiles,
  quirkydRipgrepArtifact
} from '../../src/shared/quirkyd-artifacts.ts'
import { computeQuirkydFullVersion } from './quirkyd-artifact-version.mjs'
import { NODE_RUNTIME_ASSETS, NODE_RUNTIME_PIN } from '../../src/shared/node-runtime-pin.ts'
import { findSlotProblems, readManifest } from './quirkyd-prebuild-slot-contents.mjs'
import { quirkydAgentBrowserNativeName } from '../../src/shared/quirkyd-agent-browser-name.ts'
import { runProcessSync } from '@quirky/process-host'
import { describeProcessFailure } from './process-failure-message.mjs'
import { resolveBuildSourceCommit } from './build-source-commit.mjs'
import { buildStandaloneQuirkyd } from './quirkyd-standalone-build.mjs'
import { standaloneServerTarget } from './server-build-target.mjs'

const { darkBuildMarkers } = createRequire(import.meta.url)('../dark-build-switches.cjs')

const ROOT = join(import.meta.dirname, '..', '..')
const { values } = parseArgs({ options: { standalone: { type: 'boolean' } } })
const standalone = values.standalone === true
const BUILD_TARGET = standalone ? standaloneServerTarget() : process.env.QUIRKYD_BUILD_TARGET
if (!BUILD_TARGET) {
  throw new Error('QUIRKYD_BUILD_TARGET is required; run `pnpm build:quirkyd`')
}
if (!Object.hasOwn(NODE_RUNTIME_ASSETS, BUILD_TARGET)) {
  throw new Error(`Unsupported QUIRKYD_BUILD_TARGET: ${BUILD_TARGET}`)
}
const OUT_DIR = standalone
  ? join(ROOT, 'out', 'quirkyd-standalone', BUILD_TARGET, 'quirkyd')
  : process.env.QUIRKYD_OUT_DIR
    ? resolve(process.env.QUIRKYD_OUT_DIR)
    : join(ROOT, 'out', 'quirkyd')
// Why beside quirkyd.js: every forked child and worker resolves its entry in the app root, and a
// deployment has no desktop out/main to fall back to. A missing one only shows on a host as a
// feature that never starts (the daemon's absence makes every restart kill every terminal).
const childOutFile = (role) =>
  join(OUT_DIR, quirkydChildOutputFilename(QUIRKYD_CHILD_ENTRY_POINTS[role]))
const WATCHER_OUT_FILE = childOutFile('watcher')
const DAEMON_OUT_FILE = childOutFile('daemon')
const OUT_FILE = join(OUT_DIR, QUIRKYD_LAUNCHER_FILENAME)
const SERVER_OUT_FILE = join(OUT_DIR, QUIRKYD_SERVER_ENTRY_FILENAME)
const [targetPlatform, targetArch] = BUILD_TARGET.split('-')
const runtimeAsset = NODE_RUNTIME_ASSETS[BUILD_TARGET]
// Set only when the build host can run this target's runtime.
const nodeRuntimePath = process.env.QUIRKYD_NODE_RUNTIME_PATH || null
const PREBUILDS_DIR = process.env.QUIRKYD_PREBUILDS_DIR
if (!standalone && !PREBUILDS_DIR) {
  throw new Error('QUIRKYD_PREBUILDS_DIR is required; run `pnpm build:quirkyd`')
}
const AGENT_BROWSER_NAME = quirkydAgentBrowserNativeName(
  targetPlatform,
  targetArch,
  BUILD_TARGET.endsWith('-musl') ? 'musl' : 'glibc'
)
const AGENT_BROWSER_SOURCE = join(ROOT, 'node_modules', 'agent-browser', 'bin', AGENT_BROWSER_NAME)
const AGENT_BROWSER_OUTPUT = join(OUT_DIR, AGENT_BROWSER_NAME)
const WATCHER_MODULE_DIR = join(OUT_DIR, 'node_modules', '@parcel', 'watcher')

async function stageParcelWatcher(target) {
  const requireFromWatcher = createRequire(
    join(ROOT, 'node_modules', '@parcel', 'watcher', 'index.js')
  )
  const nativeSource = await materializeWatcherPackage(target)
  const wrapperSource = requireFromWatcher.resolve('@parcel/watcher/wrapper.js')
  mkdirSync(WATCHER_MODULE_DIR, { recursive: true })
  await build({
    ...QUIRKYD_COMMONJS_MODULE_OPTIONS,
    stdin: {
      contents:
        `const {createWrapper}=require(${JSON.stringify(wrapperSource)});` +
        `module.exports=createWrapper(require('./watcher.node'));`,
      resolveDir: ROOT,
      sourcefile: 'quirkyd-parcel-watcher-entry.js'
    },
    bundle: true,
    platform: 'node',
    target: QUIRKYD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outfile: join(OUT_DIR, QUIRKYD_PARCEL_WATCHER_ENTRY),
    external: ['./watcher.node'],
    minify: true,
    sourcemap: false,
    logLevel: 'error'
  })
  copyFileSync(nativeSource, join(OUT_DIR, QUIRKYD_PARCEL_WATCHER_NATIVE))
}

/** node-pty's JS plus only this target's prebuild slot, laid out the way node-pty's loader looks. */
function stageNodePty(target) {
  const problems = findSlotProblems(readManifest(PREBUILDS_DIR), PREBUILDS_DIR, [target])
  if (problems.length > 0) {
    throw new Error(`[build-quirkyd] node-pty prebuild for ${target}: ${problems.join('; ')}`)
  }
  const slotFiles = Object.keys(readManifest(PREBUILDS_DIR).slots[target].files).sort()
  const expected = quirkydNodePtySlotFiles(target).sort()
  if (slotFiles.join('\0') !== expected.join('\0')) {
    throw new Error(
      `[build-quirkyd] ${target} prebuild ships ${slotFiles.join(', ')}; quirkyd-artifacts.ts expects ${expected.join(', ')}`
    )
  }
  const sourceDir = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'))
  for (const artifact of QUIRKYD_NODE_PTY_JS_ARTIFACTS) {
    const destination = join(OUT_DIR, artifact)
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(sourceDir, artifact.slice(QUIRKYD_NODE_PTY_DIR.length + 1)), destination)
  }
  for (const file of expected) {
    const destination = join(OUT_DIR, QUIRKYD_NODE_PTY_DIR, 'build', 'Release', ...file.split('/'))
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(PREBUILDS_DIR, target, ...file.split('/')), destination)
    if (file === 'spawn-helper') {
      chmodSync(destination, 0o755)
    }
  }
}

rmSync(OUT_DIR, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })
writeFileSync(join(OUT_DIR, QUIRKYD_SERVER_TARGET_FILENAME), `${BUILD_TARGET}\n`)
// Outside the artifact list, so the version hash and every deploy ignore it.
for (const marker of darkBuildMarkers()) {
  writeFileSync(join(OUT_DIR, marker.fileName), marker.text)
}
if (!standalone) {
  writeFileSync(
    join(OUT_DIR, QUIRKYD_NODE_RUNTIME_MARKER_FILENAME),
    `${runtimeAsset.executableSha256}\n`
  )
  stageNodePty(BUILD_TARGET)
  await stageParcelWatcher(BUILD_TARGET)
}
const emojiDatasetOutput = join(OUT_DIR, QUIRKYD_EMOJI_SHORTCODE_DATASET)
mkdirSync(dirname(emojiDatasetOutput), { recursive: true })
copyFileSync(
  createRequire(import.meta.url).resolve('emojibase-data/en/shortcodes/emojibase.json'),
  emojiDatasetOutput
)
await stageQuirkydLinearSdk(ROOT, OUT_DIR)
stageQuirkydTypescriptLanguage(ROOT, OUT_DIR)
// The desktop template omits it: ~10 MB per target, and quirkyd already treats it as optional.
if (existsSync(AGENT_BROWSER_SOURCE) && process.env.QUIRKYD_OMIT_AGENT_BROWSER !== '1') {
  copyFileSync(AGENT_BROWSER_SOURCE, AGENT_BROWSER_OUTPUT)
  chmodSync(AGENT_BROWSER_OUTPUT, 0o755)
}
{
  const [, ripgrepPlatform, ripgrepName] = quirkydRipgrepArtifact(BUILD_TARGET).split('/')
  const outputDir = join(OUT_DIR, 'ripgrep', ripgrepPlatform)
  mkdirSync(outputDir, { recursive: true })
  const outputPath = join(outputDir, ripgrepName)
  copyFileSync(
    join(ROOT, 'node_modules', '@vscode', 'ripgrep-universal', 'bin', ripgrepPlatform, ripgrepName),
    outputPath
  )
  chmodSync(outputPath, 0o755)
}
cpSync(join(ROOT, 'resources', 'licenses', 'ripgrep'), join(OUT_DIR, 'ripgrep', 'licenses'), {
  recursive: true
})
cpSync(join(ROOT, 'resources', 'native-chat-visuals'), join(OUT_DIR, 'native-chat-visuals'), {
  recursive: true
})
stageQuirkydMobileWebBundle(OUT_DIR)
await stageQuirkydBundledPlugins(ROOT, OUT_DIR)

/** Why one call per child and not one `outdir` build: esbuild mirrors each entry's source
 *  directory under `outdir`, and both children must land flat beside quirkyd.js — that is where
 *  their runtime resolvers look for them. */
function buildForkedChild(entryPoint, outfile) {
  return build({
    ...QUIRKYD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'node',
    target: QUIRKYD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outfile,
    external: QUIRKYD_EXTERNAL_MODULES,
    plugins: QUIRKYD_BUNDLE_PLUGINS,
    metafile: true,
    minify: true,
    sourcemap: false,
    define: {
      ...QUIRKYD_COMMONJS_MODULE_OPTIONS.define,
      'process.env.NODE_ENV': '"production"'
    },
    logLevel: 'error'
  })
}

const childResults = await Promise.all(
  Object.entries(QUIRKYD_CHILD_ENTRY_POINTS)
    .filter(([name]) => !standalone || name !== 'watcher')
    .map(([, entryPoint]) =>
      buildForkedChild(
        join(ROOT, entryPoint),
        join(OUT_DIR, quirkydChildOutputFilename(entryPoint))
      )
    )
)

const result = await buildQuirkydEntry(SERVER_OUT_FILE)
const cliResult = await buildQuirkydCli(join(OUT_DIR, QUIRKYD_CLI_ENTRY_FILENAME))
const { version: cliVersion } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
// Why commit: `quirky skills install|update` pins official skills to it, as the desktop CLI does.
const cliPackage = {
  type: 'commonjs',
  private: true,
  version: cliVersion,
  commit: resolveBuildSourceCommit()
}
writeFileSync(join(OUT_DIR, QUIRKYD_CLI_PACKAGE_FILENAME), `${JSON.stringify(cliPackage)}\n`)
const launcherResult = standalone ? null : await buildQuirkydLauncher(OUT_FILE)

const output = Object.values(result.metafile.outputs).find(
  (o) => o.entryPoint === 'src/main/quirkyd/main.ts'
)
// Why check `original` and not just `path`: when electron is bundleable, esbuild
// rewrites `path` to the resolved file under node_modules and the naive check passes
// while the package is very much in the bundle.
// Why both metafiles: the forked children ship in the same deployment and runtime. A
// daemon-entry that reached electron would fail at fork time, on the
// path whose whole point is that terminals survive.
function collectImporters(metafiles, matches) {
  const importers = new Set()
  for (const metafile of metafiles) {
    for (const [file, info] of Object.entries(metafile.inputs)) {
      for (const imported of info.imports ?? []) {
        if (matches(imported.original ?? imported.path)) {
          importers.add(file)
        }
      }
    }
  }
  return importers
}

const metafiles = [
  result.metafile,
  cliResult.metafile,
  ...childResults.map((child) => child.metafile)
]
if (launcherResult) {
  metafiles.push(launcherResult.metafile)
}
const electronImporters = collectImporters(
  metafiles,
  (specifier) => specifier === 'electron' || specifier.startsWith('electron/')
)
const sqliteImporters = collectImporters(metafiles, (specifier) => specifier === 'node:sqlite')
const umdInputs = metafiles.flatMap((metafile) =>
  Object.keys(metafile.inputs).filter((file) => /[\\/]lib[\\/]umd[\\/]/.test(file))
)

const graphErrors = []
if (electronImporters.size > 0) {
  graphErrors.push(
    `${electronImporters.size} module(s) in the bundle import electron:\n${[...electronImporters]
      .map((file) => `  - ${file}`)
      .join('\n')}`
  )
}
if (sqliteImporters.size > 0) {
  graphErrors.push(
    `${sqliteImporters.size} module(s) in the bundle import node:sqlite:\n${[...sqliteImporters]
      .map((file) => `  - ${file}`)
      .join('\n')}`
  )
}
if (umdInputs.length > 0) {
  graphErrors.push(
    `${umdInputs.length} UMD module(s) in the bundle; resolve their ESM build in QUIRKYD_BUNDLE_PLUGINS:\n${umdInputs
      .map((file) => `  - ${file}`)
      .join('\n')}`
  )
}

if (graphErrors.length > 0) {
  console.error(`[build-quirkyd] ${graphErrors.join('\n')}`)
  // Why this can exceed the ratchet baseline: the ratchet measures the graph reachable
  // from quirky-runtime + runtime-rpc, but this entry also imports ipc/pty directly to
  // install the PTY controller. Once quirkyd ships, it should become a ratchet entry
  // point so the two numbers cannot drift.
  process.exitCode = 1
} else if (standalone) {
  buildStandaloneQuirkyd({ root: ROOT, outDir: OUT_DIR, serverEntry: SERVER_OUT_FILE })
} else {
  // Why smoke-load and not just read the metafile: the import scan proves no module
  // *names* electron, but the rollback graph can still fail to resolve under plain Node — a
  // dynamic require, a missing native, a top-level throw. The plain-node-entry-guard
  // smoke-loads its entries for exactly this reason, and quirkyd cannot join that guard
  // because it is an esbuild artifact rather than a rollup input.
  // Why an exit code and not a message match: these bundles are minified onto one line, so
  // Node's uncaught-exception report echoes that whole line — which contains every string
  // literal in the bundle. A crash therefore "matches" any expected message, and a textual
  // assertion passes against a bundle that never loaded.
  const smoke = spawnSync(process.execPath, [SERVER_OUT_FILE, '--quirkyd-smoke-load-check'], {
    encoding: 'utf8',
    timeout: 60_000
  })
  const smokeOutput = `${smoke.stdout ?? ''}${smoke.stderr ?? ''}`
  if (smoke.error || smoke.signal || smoke.status !== 0) {
    console.error(
      `[build-quirkyd] the bundle lost Node load compatibility.\n` +
        `Expected a clean load-check exit, got status=${smoke.status ?? 'none'} ` +
        `signal=${smoke.signal ?? 'none'} ` +
        `error=${smoke.error?.message ?? 'none'}\n${smokeOutput.slice(0, 2000)}`
    )
    process.exitCode = 1
  }
  const providerSmoke = runProcessSync({
    program: process.execPath,
    args: [SERVER_OUT_FILE, '--quirkyd-structured-provider-load-check'],
    timeoutMs: 60_000
  })
  if (providerSmoke.code !== 0 || providerSmoke.timedOut || providerSmoke.outputTruncated) {
    console.error(
      `[build-quirkyd] the packaged structured provider failed to load.\n${describeProcessFailure(providerSmoke)}`
    )
    process.exitCode = 1
  }
  // Why require + parseArgs and not a real daemon: requiring the bundle evaluates every
  // top-level import, and calling its exported argv parser proves the entry's own code is
  // there rather than a graph that merely resolved. Booting one would need a socket, a
  // token and a PTY — `smoke:quirkyd-terminal` does that end to end, through quirkyd.
  // The verdict is carried by the exit code for the same minification reason as above.
  const daemonSmoke = spawnSync(
    process.execPath,
    [
      '-e',
      `const mod = require(${JSON.stringify(DAEMON_OUT_FILE)})\n` +
        `if (typeof mod.parseArgs !== 'function') { process.exit(3) }\n` +
        `try { mod.parseArgs([]); process.exit(4) } catch { process.exit(0) }`
    ],
    {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, QUIRKY_DAEMON_ENTRY_LOAD_CHECK: '1' }
    }
  )
  const daemonSmokeOutput = `${daemonSmoke.stdout ?? ''}${daemonSmoke.stderr ?? ''}`
  if (daemonSmoke.error || daemonSmoke.signal || daemonSmoke.status !== 0) {
    console.error(
      `[build-quirkyd] the daemon child lost Node load compatibility.\n` +
        `Expected a clean load check, got status=${daemonSmoke.status ?? 'none'} ` +
        `signal=${daemonSmoke.signal ?? 'none'} ` +
        `error=${daemonSmoke.error?.message ?? 'none'}\n${daemonSmokeOutput.slice(0, 2000)}`
    )
    process.exitCode = 1
  }
  const watcherFailure = nodeRuntimePath ? await smokeLoadWatcherChild(nodeRuntimePath) : null
  if (watcherFailure) {
    console.error(
      `[build-quirkyd] the watcher child failed under the bundled runtime.\n${watcherFailure}`
    )
    process.exitCode = 1
  }
}

/** @type {{ label: string, smoke: (outDir: string, options?: { runtimePath?: string }) => unknown }[]} */
const workerSmokes = [
  { label: 'profile state worker', smoke: smokeProfileStateWorkers },
  { label: 'foreign SQLite reader worker', smoke: smokeForeignSqliteReaderWorker },
  { label: 'session scanner service', smoke: smokeSessionScannerService }
]
// Each shipped child is checked under the build's Node and, when set, the pinned runtime.
for (const { label, smoke } of standalone ? [] : workerSmokes) {
  try {
    await smoke(OUT_DIR)
    if (nodeRuntimePath) {
      await smoke(OUT_DIR, { runtimePath: nodeRuntimePath })
    }
  } catch (error) {
    console.error(`[build-quirkyd] ${label} check failed:`, error)
    process.exitCode = 1
  }
}

// Why a content hash and not QUIRKYD_VERSION alone: the remote install directory is keyed on
// this string, so two different builds carrying one version would share a directory — and an
// already-`.install-complete` dir is never re-uploaded. The deploy would silently run stale
// bytes while reporting the new version.
if (process.exitCode !== 1) {
  const fullVersion = computeQuirkydFullVersion(OUT_DIR, {
    target: BUILD_TARGET,
    agentBrowserFilename: AGENT_BROWSER_NAME,
    standalone
  })
  writeFileSync(join(OUT_DIR, QUIRKYD_VERSION_FILENAME), fullVersion)
  if (standalone) {
    console.log(`[build-quirkyd] ok — ${fullVersion} (standalone Bun)`)
  } else {
    console.log(
      `[build-quirkyd] ok — ${fullVersion}, ${(output.bytes / 1024 / 1024).toFixed(2)} MB, ${Object.keys(output.inputs).length} modules, zero electron and node:sqlite imports, Node ${NODE_RUNTIME_PIN.version} referenced.`
    )
  }
}

// Verify the shipped native watcher actually subscribes under the bundled runtime.
async function smokeLoadWatcherChild(runtimePath) {
  const probeDir = mkdtempSync(join(tmpdir(), 'quirkyd-watcher-smoke-'))
  const child = fork(WATCHER_OUT_FILE, [], {
    execPath: runtimePath,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  })
  let stderr = ''
  let subscribed = false
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk)
  })
  try {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve(`Watcher did not complete its subscription within 30s.\n${stderr.slice(0, 2000)}`)
      }, 30_000)
      const settle = (failure) => {
        clearTimeout(timer)
        resolve(failure)
      }
      child.on('message', (message) => {
        subscribed ||= message?.op === 'subscribed'
        if (message?.op === 'subscribed' || message?.op === 'subscribe-failed') {
          child.disconnect()
        }
      })
      child.on('error', (error) => settle(`fork failed: ${error.message}`))
      // Why exit and not disconnect: the child exits 0 on disconnect, so a non-zero code
      // or a signal here is a load failure rather than a clean teardown.
      child.on('exit', (code, signal) =>
        settle(
          code === 0 && subscribed
            ? null
            : `subscribed=${subscribed} exit code=${code} signal=${signal}\n${stderr.slice(0, 2000)}`
        )
      )
      child.send({ op: 'subscribe', id: 1, dir: probeDir, opts: {} })
    })
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
}
