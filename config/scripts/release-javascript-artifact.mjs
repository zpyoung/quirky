import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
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
const isCompanionFile = (path) =>
  COMPANION_FILES.includes(path) || path.startsWith('renderer/local-assets/')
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
  // a complete build has no part; CI builds the stock app and its companion in separate jobs
  const part = env.QUIRKY_RELEASE_JAVASCRIPT_PART
  if (part) {
    assert(['stock', 'companion'].includes(part), `Unknown JavaScript bundle part: ${part}`)
    assert.equal(identity, 'dev', 'A partial bundle requires development identity')
    assert(env.QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA, 'A partial bundle requires its source SHA')
    assert.equal(
      env.QUIRKY_SKIP_MODULE_COMPANION === '1',
      part === 'stock',
      'Only the stock part skips the local module companion'
    )
    assert(
      part === 'stock' || env.QUIRKY_MAIN_KEEP_NAMES !== '1',
      'The companion part has no main names to retain'
    )
  }
  const mainKeepNames = identity === 'dev' && env.QUIRKY_MAIN_KEEP_NAMES === '1'
  if (mainKeepNames) {
    assert(env.QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA, 'Startup bundle requires its source SHA')
    assert(
      part === 'stock' || env.QUIRKY_SKIP_MODULE_COMPANION !== '1',
      'Startup bundle requires the local module companion'
    )
  }
  // omitted rather than false so ordinary builds keep their exact manifest configuration
  return {
    sourceSha,
    version,
    packageManager,
    identity,
    ...(mainKeepNames && { mainKeepNames }),
    ...(part && { part })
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

function verifyRequiredFiles(files, part) {
  const present = new Set(files.map((file) => file.path))
  const required = [
    ...(part === 'companion' ? [] : REQUIRED_FILES),
    ...(part === 'stock' ? [] : COMPANION_FILES)
  ]
  for (const file of required) {
    assert(present.has(file), `Missing JavaScript output: ${file}`)
  }
  if (part) {
    const stray = files.find(({ path }) => isCompanionFile(path) !== (part === 'companion'))
    assert(!stray, `Unexpected file in the ${part} bundle: ${stray?.path}`)
  }
}

export function packReleaseJavascript({ root = process.cwd(), artifactDir, configuration }) {
  configuration ??= releaseJavascriptConfiguration(root)
  const out = join(root, 'out')
  const files = javascriptInventory(out)
  verifyRequiredFiles(files, configuration.part)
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

function extractVerified({ root, artifactDir, configuration, directory }) {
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
  mkdirSync(directory)
  command(getTarProgram(), ['-xzf', archive, '-C', directory], root)
  const staged = join(directory, 'out')
  const files = javascriptInventory(staged)
  verifyRequiredFiles(files, configuration.part)
  assert.deepEqual(files, manifest.files, 'JavaScript file inventory differs')
  return { manifest, staged }
}

/**
 * Replaces `out` with a verified bundle. With `companionDir`, `configuration` must be the stock
 * part and the companion part of the same source is added, which gives a complete build.
 */
export function restoreReleaseJavascript({
  root = process.cwd(),
  artifactDir,
  companionDir,
  configuration
}) {
  configuration ??= releaseJavascriptConfiguration(root)
  mkdirSync(join(root, '.build'), { recursive: true })
  const temporary = mkdtempSync(join(root, '.build', 'release-javascript-'))
  let manifest
  try {
    const stock = extractVerified({
      root,
      artifactDir,
      configuration,
      directory: join(temporary, 'bundle')
    })
    const { staged } = stock
    manifest = stock.manifest
    if (companionDir) {
      assert.equal(configuration.part, 'stock', 'A companion can only join the stock part')
      const expected = { ...configuration, part: 'companion' }
      delete expected.mainKeepNames
      const companion = extractVerified({
        root,
        artifactDir: companionDir,
        configuration: expected,
        directory: join(temporary, 'companion')
      })
      for (const { path } of companion.manifest.files) {
        const destination = join(staged, path)
        assert(!existsSync(destination), `Both bundle parts contain ${path}`)
        mkdirSync(dirname(destination), { recursive: true })
        renameSync(join(companion.staged, path), destination)
      }
      const files = [...manifest.files, ...companion.manifest.files]
      verifyRequiredFiles(files)
      manifest = {
        ...manifest,
        archiveBytes: manifest.archiveBytes + companion.manifest.archiveBytes,
        files
      }
    }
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
  const [mode, artifact, companion] = process.argv.slice(2)
  if (mode === 'identity') {
    console.log(releaseBuildIdentity(process.env.RELEASE_TAG))
  } else {
    const artifactDir = resolve(artifact ?? '.build/release-javascript')
    const result =
      mode === 'pack'
        ? packReleaseJavascript({ artifactDir })
        : mode === 'restore'
          ? restoreReleaseJavascript({
              artifactDir,
              companionDir: companion && resolve(companion)
            })
          : assert.fail('Expected pack, restore, or identity')
    console.log(
      `[release-javascript] ${mode}: ${result.files.length} files, ${result.archiveBytes} archived bytes`
    )
  }
}
