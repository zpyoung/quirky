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
const COMPANION_PAGES = LOCAL_MODULE_RENDERER_FILES.map((html) => {
  const name = /local-(\w+)\.html$/.exec(html)[1]
  return {
    html,
    loader: `local-assets/${name}-loaders.js`,
    boot: `local-assets/${name}-boot.js`
  }
})
const COMPANION_RUNTIME = 'local-assets/runtime.js'
const COMPANION_FILES = [
  ...LOCAL_MODULE_COMPILER_FILES,
  ...LOCAL_MODULE_RENDERER_FILES,
  `renderer/${COMPANION_RUNTIME}`,
  ...COMPANION_PAGES.map(({ loader }) => `renderer/${loader}`)
]
const isCompanionFile = (path) =>
  COMPANION_FILES.includes(path) || path.startsWith('renderer/local-assets/')
const isMainFile = (path) => path.startsWith('main/')
const partOwnsFile = (part, path) =>
  part === 'named-main' ? isMainFile(path) : isCompanionFile(path) === (part === 'companion')
const NATIVE_FILE = /\.(?:node|exe|dll|dylib|so(?:\.\d+)*|a)$/i
const ARCHIVE_NAME = 'release-javascript.tar.gz'
const STORYBOOK_OUTPUTS = ['storybook', 'storybook-review']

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
  // a complete build has no part; CI builds the stock app and its companion in separate jobs, and
  // a main process with retained names that can replace the stock app's
  const part = env.QUIRKY_RELEASE_JAVASCRIPT_PART
  if (part) {
    assert(
      ['stock', 'companion', 'named-main'].includes(part),
      `Unknown JavaScript bundle part: ${part}`
    )
    assert.equal(identity, 'dev', 'A partial bundle requires development identity')
    assert(env.QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA, 'A partial bundle requires its source SHA')
    assert.equal(
      env.QUIRKY_SKIP_MODULE_COMPANION === '1',
      part !== 'companion',
      'Every part but the companion skips the local module companion'
    )
    assert.equal(
      env.QUIRKY_MAIN_KEEP_NAMES === '1',
      part === 'named-main',
      'Only the named main part retains main names'
    )
  }
  const mainKeepNames = identity === 'dev' && env.QUIRKY_MAIN_KEEP_NAMES === '1'
  if (mainKeepNames) {
    assert(env.QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA, 'Startup bundle requires its source SHA')
    assert(
      part || env.QUIRKY_SKIP_MODULE_COMPANION !== '1',
      'Startup bundle requires the local module companion'
    )
  }
  const exposeStore = env.VITE_EXPOSE_STORE === 'true'
  if (exposeStore) {
    assert(part, 'Only a CI package part may expose the renderer store')
  }
  // omitted rather than false so ordinary builds keep their exact manifest configuration
  return {
    sourceSha,
    version,
    packageManager,
    identity,
    ...(mainKeepNames && { mainKeepNames }),
    ...(part && { part }),
    ...(exposeStore && { exposeStore })
  }
}

export function javascriptInventory(
  directory,
  prefix = '',
  { excludeHostOutput = false, excludeStorybook = false } = {}
) {
  return readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    .flatMap((entry) => {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      if (excludeStorybook && STORYBOOK_OUTPUTS.includes(name)) {
        return []
      }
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

/** Every companion page must load the runtime, its own loaders and entry assets that exist. */
function verifyCompanionPages(directory, present) {
  const read = (path) => readFileSync(join(directory, path), 'utf8')
  const requireAsset = (asset, referrer) =>
    assert(
      present.has(`renderer/${asset}`),
      `Missing JavaScript output: renderer/${asset}, referenced by ${referrer}`
    )
  const guarded = JSON.parse(read('local-modules/graph.json')).boot
  for (const { html, loader, boot } of COMPANION_PAGES) {
    const page = read(html)
    const scripts = [...page.matchAll(/<script\b[^>]*\bsrc="\.\/([^"]+)"/g)].map(([, src]) => src)
    for (const script of [COMPANION_RUNTIME, loader]) {
      assert(scripts.includes(script), `${html} does not load ${script}`)
    }
    const entry = /<script\s+type="module"[^>]*\bsrc="\.\/(local-assets\/[^"]+)"/.exec(page)?.[1]
    assert(entry, `Missing companion entry script in ${html}`)
    for (const [, asset] of page.matchAll(/\b(?:src|href)="\.\/(local-assets\/[^"]+)"/g)) {
      requireAsset(asset, html)
    }
    if (!guarded) {
      continue
    }
    assert.equal(entry, boot, `${html} must enter through its guarded boot`)
    const code = read(`renderer/${boot}`)
    // the boot script imports the installed entry, the providers and the factories
    const imports = [...code.matchAll(/\bimport\("\.\/([^"]+)"\)/g)]
    assert.equal(imports.length, 3, `Incomplete guarded boot: ${boot}`)
    for (const [, file] of imports) {
      requireAsset(`local-assets/${file}`, boot)
    }
    for (const [, stylesheet] of code.matchAll(/"(local-assets\/[^"]+)"/g)) {
      requireAsset(stylesheet, boot)
    }
  }
}

function verifyRequiredFiles(directory, files, part) {
  const present = new Set(files.map((file) => file.path))
  const required = [
    ...REQUIRED_FILES.filter((file) => !part || partOwnsFile(part, file)),
    ...COMPANION_FILES.filter((file) => !part || partOwnsFile(part, file))
  ]
  for (const file of required) {
    assert(present.has(file), `Missing JavaScript output: ${file}`)
  }
  if (!part || part === 'companion') {
    verifyCompanionPages(directory, present)
  }
  if (part) {
    const stray = files.find(({ path }) => !partOwnsFile(part, path))
    assert(!stray, `Unexpected file in the ${part} bundle: ${stray?.path}`)
  }
}

export function packReleaseJavascript({ root = process.cwd(), artifactDir, configuration }) {
  configuration ??= releaseJavascriptConfiguration(root)
  const out = join(root, 'out')
  const tree = configuration.part === 'named-main' ? 'main' : ''
  const files = javascriptInventory(join(out, tree), tree, { excludeStorybook: true })
  verifyRequiredFiles(out, files, configuration.part)
  mkdirSync(artifactDir, { recursive: true })
  const archive = join(artifactDir, ARCHIVE_NAME)
  const excludes = STORYBOOK_OUTPUTS.map((name) => `--exclude=out/${name}`)
  command(
    getTarProgram(),
    ['-czf', archive, ...excludes, '-C', root, tree ? 'out/main' : 'out'],
    root
  )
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
  verifyRequiredFiles(staged, files, configuration.part)
  assert.deepEqual(files, manifest.files, 'JavaScript file inventory differs')
  return { manifest, staged }
}

/**
 * Replaces `out` with a verified bundle. With `companionDir`, `configuration` must be the stock
 * part and the companion part of the same source is added, which gives a complete build. With
 * `namedMainDir`, that part's main process replaces the stock one.
 */
export function restoreReleaseJavascript({
  root = process.cwd(),
  artifactDir,
  companionDir,
  namedMainDir,
  configuration
}) {
  configuration ??= releaseJavascriptConfiguration(root)
  assert(
    !configuration.part || configuration.part === 'stock',
    `The ${configuration.part} part cannot replace the build on its own`
  )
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
    if (namedMainDir) {
      assert.equal(configuration.part, 'stock', 'A named main can only join the stock part')
      const named = extractVerified({
        root,
        artifactDir: namedMainDir,
        configuration: { ...configuration, part: 'named-main', mainKeepNames: true },
        directory: join(temporary, 'named-main')
      })
      rmSync(join(staged, 'main'), { recursive: true })
      renameSync(join(named.staged, 'main'), join(staged, 'main'))
      const files = [
        ...manifest.files.filter(({ path }) => !isMainFile(path)),
        ...named.manifest.files
      ]
      verifyRequiredFiles(staged, files, 'stock')
      manifest = {
        ...manifest,
        archiveBytes: manifest.archiveBytes + named.manifest.archiveBytes,
        files
      }
    }
    if (companionDir) {
      assert.equal(configuration.part, 'stock', 'A companion can only join the stock part')
      const expected = { ...configuration, part: 'companion' }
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
      verifyRequiredFiles(staged, files)
      manifest = {
        ...manifest,
        archiveBytes: manifest.archiveBytes + companion.manifest.archiveBytes,
        files
      }
    }
    rmSync(join(root, 'out'), { recursive: true, force: true })
    renameSync(staged, join(root, 'out'))
    chmodSync(join(root, 'out', 'cli', 'index.js'), 0o755)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
  return manifest
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const [mode, artifact, companion, namedMain] = process.argv.slice(2)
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
              companionDir: companion && resolve(companion),
              namedMainDir: namedMain && resolve(namedMain)
            })
          : assert.fail('Expected pack, restore, or identity')
    console.log(
      `[release-javascript] ${mode}: ${result.files.length} files, ${result.archiveBytes} archived bytes`
    )
  }
}
