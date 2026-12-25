import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { QUIRKYD_SERVER_ENTRY_FILENAME } from '../../src/shared/quirkyd-artifacts.ts'

const root = join(import.meta.dirname, '..', '..')
const { turnedOnDarkBuildDefines } = createRequire(import.meta.url)('../dark-build-switches.cjs')

/** The server runs only inside the pinned Node 24 runtime. */
export const QUIRKYD_SERVER_BUILD_TARGET = 'node24'
// Host entry points must load before Quirky selects its bundled runtime.
const QUIRKYD_COMPAT_BUILD_TARGET = 'node18'

export const QUIRKYD_ENTRY_POINT = 'src/main/quirkyd/main.ts'
export const QUIRKYD_LAUNCHER_ENTRY_POINT = 'src/main/quirkyd/launcher.ts'
export const QUIRKYD_CHILD_ENTRY_POINTS = {
  pluginHost: 'src/main/plugins/plugin-host-entry.ts',
  pluginWorkflow: 'src/main/plugins/plugin-workflow-entry.ts',
  watcher: 'src/main/ipc/parcel-watcher-process-entry.ts',
  daemon: 'src/main/daemon/daemon-entry.ts',
  writer: 'src/main/persistence/profile-state/profile-state-writer-worker-entry.ts',
  backup: 'src/main/persistence/profile-state/profile-state-backup-worker-entry.ts',
  foreignSqliteReader: 'src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts',
  keyedJsonCacheWorker: 'src/main/sqlite/keyed-json-row-cache-worker-entry.ts',
  portScanCommandWorker: 'src/main/ports/port-scan-command-worker-entry.ts',
  sessionScanner: 'src/main/ai-vault/session-scanner-service-entry.ts',
  languageServer: 'src/main/language-navigation/language-server-entry.ts',
  workerThreadChildProcess:
    'src/main/worker-thread-child-process/worker-thread-child-process-entry.ts',
  claudeProfileSetup: 'src/main/claude-accounts/claude-profile-setup-worker-entry.ts',
  sttWorker: 'src/main/speech/stt-worker.ts',
  workspaceSpaceScanWorker: 'src/main/workspace-space-scan-worker-entry.ts'
}

/** Each child ships flat beside quirkyd.js under its source basename; the runtime resolvers look there. */
export function quirkydChildOutputFilename(entryPoint) {
  return basename(entryPoint).replace(/\.ts$/, '.js')
}

export const QUIRKYD_EXTERNAL_MODULES = ['electron', 'node-pty', '@parcel/watcher', 'fsevents']

// Bundled ESM resolves from the deployed bundle, like CommonJS __filename.
export const QUIRKYD_COMMONJS_MODULE_OPTIONS = {
  banner: {
    js: 'var __quirkydModuleUrl = require("node:url").pathToFileURL(__filename).href;'
  },
  define: {
    'import.meta.url': '__quirkydModuleUrl',
    // Why only when on: an undeclared switch already reads as off, so other builds keep their bytes.
    ...turnedOnDarkBuildDefines()
  },
  logOverride: { 'empty-import-meta': 'error' }
}

// Native binaries are staged separately from every JavaScript entry.
export const externalNativeAddons = {
  name: 'external-native-addons',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /\.node$/ }, (args) => ({ path: args.path, external: true }))
  }
}

// The UMD build's relative dynamic requires cannot be bundled.
const jsoncParserEsm = {
  name: 'jsonc-parser-esm',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^jsonc-parser$/ }, () => ({
      path: join(root, 'node_modules', 'jsonc-parser', 'lib', 'esm', 'main.js')
    }))
  }
}

export const QUIRKYD_BUNDLE_PLUGINS = [jsoncParserEsm, externalNativeAddons]

export function buildQuirkydEntry(outfile) {
  return build({
    ...QUIRKYD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [join(root, QUIRKYD_ENTRY_POINT)],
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

export function buildQuirkydCli(outfile) {
  return build({
    entryPoints: [join(root, 'src/cli/index.ts')],
    bundle: true,
    platform: 'node',
    target: QUIRKYD_COMPAT_BUILD_TARGET,
    format: 'cjs',
    outfile,
    plugins: QUIRKYD_BUNDLE_PLUGINS,
    metafile: true,
    minify: true,
    sourcemap: false,
    logLevel: 'error'
  })
}

export function buildQuirkydLauncher(outfile) {
  const serverSha256 = createHash('sha256')
    .update(readFileSync(join(dirname(outfile), QUIRKYD_SERVER_ENTRY_FILENAME)))
    .digest('hex')
  return build({
    ...QUIRKYD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [join(root, QUIRKYD_LAUNCHER_ENTRY_POINT)],
    bundle: true,
    platform: 'node',
    target: QUIRKYD_COMPAT_BUILD_TARGET,
    format: 'cjs',
    outfile,
    metafile: true,
    minify: true,
    sourcemap: false,
    define: {
      ...QUIRKYD_COMMONJS_MODULE_OPTIONS.define,
      QUIRKYD_SERVER_SHA256: JSON.stringify(serverSha256)
    },
    logLevel: 'error'
  })
}
