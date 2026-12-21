import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import {
  LOCAL_MODULE_COMPILER_FILES,
  LOCAL_MODULE_RENDERER_FILES
} from '../module-lab/package-compiler.mjs'
import { describeProcessFailure } from './process-failure-message.mjs'
import { isDirectInvocation } from './script-entry-detection.mjs'
import { DESKTOP_RC_TAG, DESKTOP_STABLE_TAG } from './release-tag-patterns.mjs'
import { getTarProgram } from './zip-extractor-command.mjs'

const REQUIRED_FILES = [
  'cli/index.js',
  'main/index.js',
  'main/local-module-worker-entry.js',
  'preload/index.js',
  'renderer/index.html',
  'renderer/.vite/manifest.json',
  'renderer/.quirky-web-client-files.json',
  'web/web-index.html',
  'mobile-web/manifest.json',
  'package.json'
]
const COMPANION_FILES = [...LOCAL_MODULE_COMPILER_FILES, ...LOCAL_MODULE_RENDERER_FILES]
const NATIVE_FILE = /\.(?:node|exe|dll|dylib|so(?:\.\d+)*|a)$/i
const ARCHIVE_NAME = 'release-javascript.tar.gz'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function command(program, args, cwd) {
  const result = runProcessSync({ program, args, cwd, timeoutMs: 120_000 })
  assert.equal(result.code, 0, describeProcessFailure(result))
  return result.stdout.trim()
}

export function releaseBuildIdentity(tag) {
  if (DESKTOP_RC_TAG.test(tag)) {
    return 'rc'
  }
  if (DESKTOP_STABLE_TAG.test(tag)) {
    return 'stable'
  }
  throw new Error(`Invalid desktop release tag: ${tag}`)
}

export function releaseJavascriptConfiguration(root, env = process.env) {
  const sourceSha = command('git', ['rev-parse', 'HEAD'], root)
  assert.match(sourceSha, /^[a-f0-9]{40}$/)
  if (env.QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA) {
    assert.equal(
      sourceSha,
      env.QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA,
      'Release checkout differs from bundle source'
    )
  }
  const { version, packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const requestedIdentity = env.QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY
  const identity = requestedIdentity === 'dev' ? 'dev' : releaseBuildIdentity(`v${version}`)
  if (requestedIdentity) {
    assert.equal(requestedIdentity, identity, 'Invalid JavaScript build identity')
  }
  if (identity === 'dev') {
    assert(!env.QUIRKY_BUILD_IDENTITY, 'Development bundle must not set an official build identity')
  } else {
    assert.equal(env.QUIRKY_BUILD_IDENTITY, identity, 'Release build identity differs from version')
  }
  const mainKeepNames = identity === 'dev' && env.QUIRKY_MAIN_KEEP_NAMES === '1'
  const moduleCandidate = env.QUIRKY_MODULE_CANDIDATE === '1'
  if (moduleCandidate) {
    assert.equal(identity, 'dev', 'Candidate bundle requires development identity')
    assert(env.QUIRKY_MAIN_KEEP_NAMES !== '1', 'Candidate bundle must not retain main names')
  }
  if (mainKeepNames || moduleCandidate) {
    const variant = moduleCandidate ? 'Candidate' : 'Startup'
    assert(env.QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA, `${variant} bundle requires its source SHA`)
    assert(
      env.QUIRKY_SKIP_MODULE_COMPANION !== '1',
      `${variant} bundle requires the local module companion`
    )
  }
  const moduleStock = env.QUIRKY_MODULE_STOCK === '1'
  if (moduleStock) {
    assert.equal(identity, 'dev', 'Stock control bundle requires development identity')
    assert(
      !moduleCandidate && env.QUIRKY_MAIN_KEEP_NAMES !== '1',
      'Stock control bundle must not be a candidate or retain main names'
    )
    assert(env.QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA, 'Stock control bundle requires its source SHA')
    assert.equal(
      env.QUIRKY_SKIP_MODULE_COMPANION,
      '1',
      'Stock control bundle must skip the local module companion'
    )
  }
  // omitted rather than false so ordinary builds keep their exact manifest configuration
  return {
    sourceSha,
    version,
    packageManager,
    identity,
    ...(mainKeepNames && { mainKeepNames }),
    ...(moduleCandidate && { moduleCandidate }),
    ...(moduleStock && { moduleStock })
  }
}

export function javascriptInventory(directory, prefix = '', { excludeHostOutput = false } = {}) {
  return readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    .flatMap((entry) => {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      const hostOutput = ['relay', 'quirkyd-template', 'quirkyd-prebuilds'].includes(
        name.split('/')[0]
      )
      if (excludeHostOutput && hostOutput) {
        return []
      }
      assert(!entry.isSymbolicLink(), `JavaScript artifact contains a symlink: ${name}`)
      assert(!NATIVE_FILE.test(name), `JavaScript artifact contains a native binary: ${name}`)
      assert(
        !name.startsWith('local-modules/') || LOCAL_MODULE_COMPILER_FILES.includes(name),
        `JavaScript artifact contains unexpected compiler output: ${name}`
      )
      assert(!hostOutput, `JavaScript artifact contains host output: ${name}`)
      const file = join(directory, entry.name)
      if (entry.isDirectory()) {
        return javascriptInventory(file, name, { excludeHostOutput })
      }
      assert(entry.isFile(), `JavaScript artifact contains a special file: ${name}`)
      const bytes = readFileSync(file)
      return [{ path: name, bytes: bytes.length, sha256: sha256(bytes) }]
    })
}

function verifyRequiredFiles(files, { moduleStock }) {
  const present = new Set(files.map((file) => file.path))
  for (const file of [...REQUIRED_FILES, ...(moduleStock ? [] : COMPANION_FILES)]) {
    assert(present.has(file), `Missing JavaScript output: ${file}`)
  }
  if (moduleStock) {
    const companion = files.find(
      ({ path }) => COMPANION_FILES.includes(path) || path.startsWith('renderer/local-assets/')
    )
    assert(!companion, `Stock control bundle contains companion output: ${companion?.path}`)
  }
}

export function packReleaseJavascript({ root = process.cwd(), artifactDir, configuration }) {
  configuration ??= releaseJavascriptConfiguration(root)
  const out = join(root, 'out')
  const files = javascriptInventory(out)
  verifyRequiredFiles(files, configuration)
  mkdirSync(artifactDir, { recursive: true })
  const archive = join(artifactDir, ARCHIVE_NAME)
  command(getTarProgram(), ['-czf', archive, '-C', root, 'out'], root)
  const manifest = {
    schema: 1,
    configuration,
    archiveSha256: sha256(readFileSync(archive)),
    archiveBytes: statSync(archive).size,
    files
  }
  writeFileSync(join(artifactDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

export function restoreReleaseJavascript({ root = process.cwd(), artifactDir, configuration }) {
  configuration ??= releaseJavascriptConfiguration(root)
  const manifest = JSON.parse(readFileSync(join(artifactDir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.schema, 1, 'Unsupported JavaScript artifact schema')
  assert.deepEqual(manifest.configuration, configuration, 'JavaScript build configuration differs')
  const archive = join(artifactDir, ARCHIVE_NAME)
  assert.equal(sha256(readFileSync(archive)), manifest.archiveSha256, 'JavaScript archive differs')
  const entries = command(getTarProgram(), ['-tzf', archive], root).split(/\r?\n/)
  for (const entry of entries) {
    assert(entry === 'out/' || entry.startsWith('out/'), `Unexpected archive entry: ${entry}`)
    assert(
      !entry.includes('\\') && !entry.split('/').includes('..'),
      `Unsafe archive entry: ${entry}`
    )
  }
  mkdirSync(join(root, '.build'), { recursive: true })
  const temporary = mkdtempSync(join(root, '.build', 'release-javascript-'))
  try {
    command(getTarProgram(), ['-xzf', archive, '-C', temporary], root)
    const staged = join(temporary, 'out')
    const files = javascriptInventory(staged)
    verifyRequiredFiles(files, configuration)
    assert.deepEqual(files, manifest.files, 'JavaScript file inventory differs')
    rmSync(join(root, 'out'), { recursive: true, force: true })
    renameSync(staged, join(root, 'out'))
    if (process.platform !== 'win32') {
      chmodSync(join(root, 'out', 'cli', 'index.js'), 0o755)
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
  return manifest
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const [mode, artifact] = process.argv.slice(2)
  if (mode === 'identity') {
    console.log(releaseBuildIdentity(process.env.RELEASE_TAG))
  } else {
    const artifactDir = resolve(artifact ?? '.build/release-javascript')
    const result =
      mode === 'pack'
        ? packReleaseJavascript({ artifactDir })
        : mode === 'restore'
          ? restoreReleaseJavascript({ artifactDir })
          : assert.fail('Expected pack, restore, or identity')
    console.log(
      `[release-javascript] ${mode}: ${result.files.length} files, ${result.archiveBytes} archived bytes`
    )
  }
}
