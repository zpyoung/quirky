import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { afterEach, describe, expect, it } from 'vitest'
import { bootstrapScript, desktopCompanionHtml } from '../module-lab/build.mjs'
import {
  javascriptInventory,
  packReleaseJavascript,
  releaseBuildIdentity,
  releaseJavascriptConfiguration,
  restoreReleaseJavascript
} from './release-javascript-artifact.mjs'
import { getTarProgram } from './zip-extractor-command.mjs'

const directories = []
const configuration = {
  sourceSha: 'a'.repeat(40),
  version: '1.2.3-rc.4',
  packageManager: 'pnpm@12.14.0',
  identity: 'rc'
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

/** The companion output of a guarded build, with pages and boot scripts from the real emitters. */
function companionOutput() {
  const providers = 'local-assets/boot-providers-Bq1x.js'
  const factories = 'local-assets/quirky-boot-factories.js'
  const lazyStyle = 'local-assets/lazy-C2ab.css'
  const output = {
    'local-modules/compiler.cjs': 'module.exports = {}',
    'local-modules/graph.json': JSON.stringify({ boot: true, modules: {} }),
    'local-modules/styles.json': '{}',
    'renderer/local-assets/runtime.js': '(() => {})()',
    [`renderer/${providers}`]: 'export {}',
    [`renderer/${factories}`]: 'export {}',
    [`renderer/${lazyStyle}`]: ':root {}'
  }
  for (const name of ['index', 'popout', 'space']) {
    const native = `local-assets/${name}-Dk3f.js`
    const loader = `local-assets/${name}-loaders.js`
    const boot = `local-assets/${name}-boot.js`
    const style = `local-assets/${name}-Dk3f.css`
    output[`renderer/local-${name}.html`] = desktopCompanionHtml(
      `<head>
    <!-- quirky-local-module-bootstrap -->
    <script type="module" crossorigin src="./${native}"></script>
    <link rel="stylesheet" crossorigin href="./${style}">
  </head>`,
      loader,
      boot
    )
    output[`renderer/${boot}`] = bootstrapScript({
      entry: name,
      module: `src/renderer/src/${name}.tsx`,
      native,
      providers,
      factories,
      styles: [lazyStyle]
    })
    output[`renderer/${native}`] = 'export {}'
    output[`renderer/${loader}`] = '(() => {})()'
    output[`renderer/${style}`] = ':root {}'
  }
  return output
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'quirky-release-javascript-test-'))
  directories.push(root)
  const companion = companionOutput()
  for (const file of [
    'cli/index.js',
    'main/index.js',
    'main/local-module-worker-entry.js',
    'preload/index.js',
    'renderer/index.html',
    ...Object.keys(companion),
    'renderer/.vite/manifest.json',
    'renderer/.quirky-web-client-files.json',
    'web/web-index.html',
    'mobile-web/manifest.json',
    'package.json',
    'renderer/wasm/viewer.wasm',
    'main/index.js.map'
  ]) {
    const destination = join(root, 'out', file)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(
      destination,
      companion[file] ?? (file === 'cli/index.js' ? '#!/usr/bin/env node\n' : file)
    )
  }
  const artifactDir = join(root, '.build', 'artifact')
  return { root, artifactDir, configuration }
}

function configurationFixture(version = '1.2.3') {
  const root = mkdtempSync(join(tmpdir(), 'quirky-javascript-configuration-test-'))
  directories.push(root)
  const hooks = join(root, 'empty-hooks')
  mkdirSync(hooks)
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ version, packageManager: 'pnpm@12.14.0' })
  )
  for (const args of [
    ['init', '--quiet'],
    [
      '-c',
      'user.name=Build test',
      '-c',
      'user.email=build@example.test',
      '-c',
      'commit.gpgsign=false',
      '-c',
      `core.hooksPath=${hooks}`,
      'commit',
      '--allow-empty',
      '--quiet',
      '-m',
      'Build fixture'
    ]
  ]) {
    const result = runProcessSync({ program: 'git', args, cwd: root, timeoutMs: 10_000 })
    expect(result.code, result.stderr).toBe(0)
  }
  const env = { QUIRKY_BUILD_IDENTITY: 'stable' }
  return { root, env }
}

function startupConfigurationFixture() {
  const { root, env } = configurationFixture()
  const devEnv = {
    QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY: 'dev',
    QUIRKY_BUILD_IDENTITY: ''
  }
  const { sourceSha } = releaseJavascriptConfiguration(root, devEnv)
  const startupEnv = {
    ...devEnv,
    QUIRKY_MAIN_KEEP_NAMES: '1',
    QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: sourceSha
  }
  const stockEnv = {
    ...devEnv,
    QUIRKY_RELEASE_JAVASCRIPT_PART: 'stock',
    QUIRKY_SKIP_MODULE_COMPANION: '1',
    QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: sourceSha
  }
  const companionEnv = {
    ...devEnv,
    QUIRKY_RELEASE_JAVASCRIPT_PART: 'companion',
    QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: sourceSha
  }
  const namedMainEnv = {
    ...stockEnv,
    QUIRKY_RELEASE_JAVASCRIPT_PART: 'named-main',
    QUIRKY_MAIN_KEEP_NAMES: '1'
  }
  return { root, env, devEnv, startupEnv, stockEnv, companionEnv, namedMainEnv }
}

describe('release JavaScript configuration', () => {
  it.each([
    ['1.2.3', 'stable'],
    ['1.2.3-rc.4.perf', 'rc']
  ])('preserves official build checks for %s', (version, identity) => {
    const { root, env } = configurationFixture(version)
    const result = releaseJavascriptConfiguration(root, { ...env, QUIRKY_BUILD_IDENTITY: identity })
    expect(result.identity).toBe(identity)
    expect(result.sourceSha).toMatch(/^[a-f0-9]{40}$/)
  })

  it('requires explicit development mode and unset official constants', () => {
    const { root, env } = configurationFixture('0.0.0-adhoc.test')
    const devEnv = {
      ...env,
      QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY: 'dev',
      QUIRKY_BUILD_IDENTITY: ''
    }
    expect(releaseJavascriptConfiguration(root, devEnv)).toMatchObject({
      identity: 'dev',
      version: '0.0.0-adhoc.test'
    })
    expect(() =>
      releaseJavascriptConfiguration(root, { ...devEnv, QUIRKY_BUILD_IDENTITY: 'stable' })
    ).toThrow('must not set an official build identity')
    expect(() =>
      releaseJavascriptConfiguration(root, {
        ...devEnv,
        QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY: ''
      })
    ).toThrow('Invalid desktop release tag')
  })

  it('does not downgrade an official build when its identity is missing', () => {
    const { root, env } = configurationFixture()
    expect(() =>
      releaseJavascriptConfiguration(root, { ...env, QUIRKY_BUILD_IDENTITY: '' })
    ).toThrow('Release build identity differs from version')
    expect(() =>
      releaseJavascriptConfiguration(root, {
        ...env,
        QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY: 'rc'
      })
    ).toThrow('Invalid JavaScript build identity')
    expect(() =>
      releaseJavascriptConfiguration(root, {
        ...env,
        QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY: 'typo'
      })
    ).toThrow('Invalid JavaScript build identity')
  })

  it('checks the source checkout in development mode', () => {
    const { root, env } = configurationFixture()
    const devEnv = {
      ...env,
      QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY: 'dev',
      QUIRKY_BUILD_IDENTITY: ''
    }
    expect(() =>
      releaseJavascriptConfiguration(root, {
        ...devEnv,
        QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: 'b'.repeat(40)
      })
    ).toThrow('Release checkout differs from bundle source')
  })

  it('marks only source-bound development builds with retained names as startup bundles', () => {
    const { root, env, devEnv, startupEnv } = startupConfigurationFixture()
    const ordinary = releaseJavascriptConfiguration(root, devEnv)
    expect(Object.keys(ordinary)).toEqual(['sourceSha', 'version', 'packageManager', 'identity'])
    expect(releaseJavascriptConfiguration(root, startupEnv)).toStrictEqual({
      ...ordinary,
      mainKeepNames: true
    })
    expect(
      releaseJavascriptConfiguration(root, { ...env, QUIRKY_MAIN_KEEP_NAMES: '1' })
    ).toStrictEqual({ ...ordinary, identity: 'stable' })
  })

  it.each([
    [{ QUIRKY_SKIP_MODULE_COMPANION: '1' }, 'requires the local module companion'],
    [{ QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: '' }, 'requires its source SHA'],
    [
      { QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: 'b'.repeat(40) },
      'Release checkout differs from bundle source'
    ]
  ])('rejects a startup bundle configured with %o', (overrides, message) => {
    const { root, startupEnv } = startupConfigurationFixture()
    expect(() => releaseJavascriptConfiguration(root, { ...startupEnv, ...overrides })).toThrow(
      message
    )
  })

  it('marks each part of a source-bound development build', () => {
    const { root, devEnv, stockEnv, companionEnv, namedMainEnv } = startupConfigurationFixture()
    const ordinary = releaseJavascriptConfiguration(root, devEnv)
    expect(releaseJavascriptConfiguration(root, stockEnv)).toStrictEqual({
      ...ordinary,
      part: 'stock'
    })
    expect(releaseJavascriptConfiguration(root, namedMainEnv)).toStrictEqual({
      ...ordinary,
      mainKeepNames: true,
      part: 'named-main'
    })
    expect(releaseJavascriptConfiguration(root, companionEnv)).toStrictEqual({
      ...ordinary,
      part: 'companion'
    })
  })

  it('lets only package parts expose the renderer store, and records it', () => {
    const { root, env, devEnv, stockEnv, companionEnv } = startupConfigurationFixture()
    for (const partEnv of [stockEnv, companionEnv]) {
      expect(
        releaseJavascriptConfiguration(root, { ...partEnv, VITE_EXPOSE_STORE: 'true' })
      ).toStrictEqual({ ...releaseJavascriptConfiguration(root, partEnv), exposeStore: true })
    }
    for (const completeEnv of [env, devEnv]) {
      expect(() =>
        releaseJavascriptConfiguration(root, { ...completeEnv, VITE_EXPOSE_STORE: 'true' })
      ).toThrow('Only a CI package part may expose the renderer store')
    }
  })

  it.each([
    ['stock', { QUIRKY_SKIP_MODULE_COMPANION: '' }, 'Every part but the companion skips'],
    ['companion', { QUIRKY_SKIP_MODULE_COMPANION: '1' }, 'Every part but the companion skips'],
    ['companion', { QUIRKY_MAIN_KEEP_NAMES: '1' }, 'Only the named main part retains'],
    ['stock', { QUIRKY_MAIN_KEEP_NAMES: '1' }, 'Only the named main part retains'],
    ['stock', { QUIRKY_RELEASE_JAVASCRIPT_PART: 'named-main' }, 'Only the named main part retains'],
    ['stock', { QUIRKY_RELEASE_JAVASCRIPT_PART: 'renderer' }, 'Unknown JavaScript bundle part'],
    ['stock', { QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: '' }, 'requires its source SHA'],
    [
      'stock',
      { QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY: '', QUIRKY_BUILD_IDENTITY: 'stable' },
      'requires development identity'
    ]
  ])('rejects a %s part configured with %o', (part, overrides, message) => {
    const { root, stockEnv, companionEnv } = startupConfigurationFixture()
    const env = part === 'stock' ? stockEnv : companionEnv
    expect(() => releaseJavascriptConfiguration(root, { ...env, ...overrides })).toThrow(message)
  })
})

/** Packs the fixture's files as the separate bundles CI builds, with a distinct named main. */
function packedParts() {
  const {
    root: checkout,
    devEnv,
    stockEnv,
    companionEnv,
    namedMainEnv
  } = startupConfigurationFixture()
  const stock = releaseJavascriptConfiguration(checkout, stockEnv)
  const companion = releaseJavascriptConfiguration(checkout, companionEnv)
  const ordinary = releaseJavascriptConfiguration(checkout, devEnv)
  const complete = fixture()
  const inventory = javascriptInventory(join(complete.root, 'out'))
  const isCompanion = ({ path }) => /^(?:local-modules|renderer\/local-)/.test(path)
  const part = (configuration, keep) => {
    const { root, artifactDir } = fixture()
    for (const file of inventory.filter((entry) => !keep(entry))) {
      rmSync(join(root, 'out', file.path))
    }
    packReleaseJavascript({ root, artifactDir, configuration })
    return { root, artifactDir, configuration }
  }
  // a whole build tree, as the producer has; only its main process may be packed
  const named = {
    ...fixture(),
    configuration: releaseJavascriptConfiguration(checkout, namedMainEnv)
  }
  rmSync(join(named.root, 'out', 'main', 'index.js.map'))
  writeFileSync(join(named.root, 'out', 'main', 'index.js'), 'named main')
  writeFileSync(join(named.root, 'out', 'main', 'named-chunk.js'), 'named chunk')
  packReleaseJavascript(named)
  return {
    root: complete.root,
    inventory,
    ordinary,
    named,
    stock: part(stock, (file) => !isCompanion(file)),
    companion: part(companion, isCompanion)
  }
}

/** Rewrites a packed bundle after `change`, standing in for a producer that skipped pack checks. */
function repack({ root, artifactDir }, change) {
  change(join(root, 'out'))
  const archive = join(artifactDir, 'release-javascript.tar.gz')
  const result = runProcessSync({
    program: getTarProgram(),
    args: ['-czf', archive, '-C', root, 'out'],
    cwd: root,
    timeoutMs: 30_000
  })
  expect(result.code, result.stderr).toBe(0)
  const manifestPath = join(artifactDir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  writeFileSync(
    manifestPath,
    JSON.stringify({
      ...manifest,
      archiveSha256: createHash('sha256').update(readFileSync(archive)).digest('hex'),
      files: javascriptInventory(join(root, 'out'))
    })
  )
}

const REQUIRED_COMPANION_ASSETS = [
  'renderer/local-assets/runtime.js',
  'renderer/local-assets/index-loaders.js',
  'renderer/local-assets/popout-loaders.js',
  'renderer/local-assets/space-loaders.js',
  'renderer/local-assets/index-boot.js',
  'renderer/local-assets/popout-Dk3f.js',
  'renderer/local-assets/space-Dk3f.css',
  'renderer/local-assets/boot-providers-Bq1x.js',
  'renderer/local-assets/quirky-boot-factories.js',
  'renderer/local-assets/lazy-C2ab.css'
]

describe('release JavaScript transfer', () => {
  it.each(['companion', 'named'])('refuses to replace the build with %s on its own', (part) => {
    const { root, [part]: primary } = packedParts()
    const entry = join(root, 'out', 'cli', 'index.js')
    writeFileSync(entry, 'current build')
    expect(() =>
      restoreReleaseJavascript({
        root,
        artifactDir: primary.artifactDir,
        configuration: primary.configuration
      })
    ).toThrow('cannot replace the build on its own')
    expect(readFileSync(entry, 'utf8')).toBe('current build')
  })

  it.each(REQUIRED_COMPANION_ASSETS)(
    'keeps the current build when a joined companion lacks %s',
    (file) => {
      const { root, stock, companion } = packedParts()
      repack(companion, (out) => rmSync(join(out, file)))
      writeFileSync(join(root, 'out', 'main', 'index.js'), 'current build')
      expect(() =>
        restoreReleaseJavascript({
          root,
          artifactDir: stock.artifactDir,
          companionDir: companion.artifactDir,
          configuration: stock.configuration
        })
      ).toThrow(`Missing JavaScript output: ${file}`)
      expect(readFileSync(join(root, 'out', 'main', 'index.js'), 'utf8')).toBe('current build')
    }
  )

  it.each(REQUIRED_COMPANION_ASSETS)(
    'keeps the current build when a complete bundle lacks %s',
    (file) => {
      const options = fixture()
      packReleaseJavascript(options)
      repack(options, (out) => rmSync(join(out, file)))
      writeFileSync(join(options.root, 'out', 'main', 'index.js'), 'current build')
      expect(() => restoreReleaseJavascript(options)).toThrow(`Missing JavaScript output: ${file}`)
      expect(readFileSync(join(options.root, 'out', 'main', 'index.js'), 'utf8')).toBe(
        'current build'
      )
    }
  )

  it.each([
    ['index-loaders.js', 'popout-loaders.js', 'does not load local-assets/index-loaders.js'],
    ['runtime.js', 'other.js', 'does not load local-assets/runtime.js'],
    ['index-boot.js', 'index-Dk3f.js', 'must enter through its guarded boot']
  ])('refuses a page that references %s as %s', (expected, actual, message) => {
    const options = fixture()
    const page = join(options.root, 'out', 'renderer', 'local-index.html')
    writeFileSync(page, readFileSync(page, 'utf8').replace(expected, actual))
    expect(() => packReleaseJavascript(options)).toThrow(message)
  })

  it('accepts pages that enter directly when the graph has no guarded boot', () => {
    const options = fixture()
    const out = join(options.root, 'out')
    writeFileSync(join(out, 'local-modules', 'graph.json'), JSON.stringify({ modules: {} }))
    for (const name of ['index', 'popout', 'space']) {
      const page = join(out, 'renderer', `local-${name}.html`)
      writeFileSync(page, readFileSync(page, 'utf8').replace(`${name}-boot.js`, `${name}-Dk3f.js`))
      rmSync(join(out, 'renderer', 'local-assets', `${name}-boot.js`))
    }
    packReleaseJavascript(options)
    expect(restoreReleaseJavascript(options).configuration).toEqual(configuration)
  })

  it('joins the stock and companion parts into the complete build', () => {
    const { root, inventory, stock, companion } = packedParts()
    writeFileSync(join(root, 'out', 'stale.js'), 'old')
    const stockOnly = { root, artifactDir: stock.artifactDir, configuration: stock.configuration }
    restoreReleaseJavascript(stockOnly)
    expect(
      javascriptInventory(join(root, 'out')).filter(({ path }) => path.includes('local-modules/'))
    ).toEqual([])
    restoreReleaseJavascript({ ...stockOnly, companionDir: companion.artifactDir })
    expect(javascriptInventory(join(root, 'out'))).toEqual(inventory)
  })

  it('replaces the whole stock main process with the named one and changes nothing else', () => {
    const { root, inventory, stock, companion, named } = packedParts()
    const { files } = restoreReleaseJavascript({
      root,
      artifactDir: stock.artifactDir,
      companionDir: companion.artifactDir,
      namedMainDir: named.artifactDir,
      configuration: stock.configuration
    })
    const isMain = ({ path }) => path.startsWith('main/')
    const restored = javascriptInventory(join(root, 'out'))
    expect(restored.filter(isMain)).toEqual(
      javascriptInventory(join(named.root, 'out', 'main'), 'main')
    )
    expect(restored.filter((file) => !isMain(file))).toEqual(
      inventory.filter((file) => !isMain(file))
    )
    const byPath = (left, right) => (left.path < right.path ? -1 : 1)
    expect([...files].sort(byPath)).toEqual([...restored].sort(byPath))
  })

  it('refuses a named main from another source, a swapped part, or an incomplete one', () => {
    const { root, stock, companion, named } = packedParts()
    writeFileSync(join(root, 'out', 'main', 'index.js'), 'current build')
    const restore = (options) => () =>
      restoreReleaseJavascript({
        root,
        artifactDir: stock.artifactDir,
        configuration: stock.configuration,
        ...options
      })
    for (const namedMainDir of [stock.artifactDir, companion.artifactDir]) {
      expect(restore({ namedMainDir })).toThrow('JavaScript build configuration differs')
    }
    expect(restore({ artifactDir: named.artifactDir })).toThrow(
      'JavaScript build configuration differs'
    )
    const other = { ...named, artifactDir: join(named.root, '.build', 'other') }
    packReleaseJavascript({
      ...other,
      configuration: { ...named.configuration, sourceSha: 'b'.repeat(40) }
    })
    expect(restore({ namedMainDir: other.artifactDir })).toThrow(
      'JavaScript build configuration differs'
    )
    rmSync(join(named.root, 'out', 'main', 'local-module-worker-entry.js'))
    expect(() => packReleaseJavascript(named)).toThrow(
      'Missing JavaScript output: main/local-module-worker-entry.js'
    )
    expect(readFileSync(join(root, 'out', 'main', 'index.js'), 'utf8')).toBe('current build')
  })

  it('refuses parts from another source, in the wrong place, or with stray files', () => {
    const { root, ordinary, stock, companion } = packedParts()
    const restore = (options) => () => restoreReleaseJavascript({ root, ...options })
    const parts = { artifactDir: stock.artifactDir, companionDir: companion.artifactDir }
    writeFileSync(join(root, 'out', 'main', 'index.js'), 'current build')
    expect(
      restore({ ...parts, configuration: { ...stock.configuration, sourceSha: 'b'.repeat(40) } })
    ).toThrow('JavaScript build configuration differs')
    expect(restore({ ...parts, configuration: ordinary })).toThrow(
      'JavaScript build configuration differs'
    )
    expect(
      restore({
        artifactDir: stock.artifactDir,
        companionDir: stock.artifactDir,
        configuration: stock.configuration
      })
    ).toThrow('JavaScript build configuration differs')
    expect(
      restore({ artifactDir: companion.artifactDir, configuration: stock.configuration })
    ).toThrow('JavaScript build configuration differs')
    expect(readFileSync(join(root, 'out', 'main', 'index.js'), 'utf8')).toBe('current build')

    const complete = fixture()
    for (const { configuration } of [stock, companion]) {
      expect(() => packReleaseJavascript({ ...complete, configuration })).toThrow(
        `Unexpected file in the ${configuration.part} bundle`
      )
    }
  })

  it.each([
    ['startup', 'ordinary'],
    ['ordinary', 'startup']
  ])('refuses to restore a %s development bundle as %s', (packed, restored) => {
    const { root, devEnv, startupEnv } = startupConfigurationFixture()
    const configurations = {
      ordinary: releaseJavascriptConfiguration(root, devEnv),
      startup: releaseJavascriptConfiguration(root, startupEnv)
    }
    const options = fixture()
    packReleaseJavascript({ ...options, configuration: configurations[packed] })
    writeFileSync(join(options.root, 'out', 'main', 'index.js'), 'current build')
    expect(() =>
      restoreReleaseJavascript({ ...options, configuration: configurations[restored] })
    ).toThrow('JavaScript build configuration differs')
    expect(readFileSync(join(options.root, 'out', 'main', 'index.js'), 'utf8')).toBe(
      'current build'
    )
    restoreReleaseJavascript({ ...options, configuration: configurations[packed] })
    expect(readFileSync(join(options.root, 'out', 'main', 'index.js'), 'utf8')).toBe(
      'main/index.js'
    )
  })

  it('restores development bundles and rejects them for an official build', () => {
    const options = fixture()
    const devConfiguration = { ...configuration, identity: 'dev' }
    packReleaseJavascript({ ...options, configuration: devConfiguration })
    expect(() => restoreReleaseJavascript(options)).toThrow(
      'JavaScript build configuration differs'
    )
    expect(
      restoreReleaseJavascript({ ...options, configuration: devConfiguration }).configuration
    ).toEqual(devConfiguration)
  })

  it('keeps runtime assets but omits Storybook builds and review data from the archive', () => {
    const options = fixture()
    const before = javascriptInventory(join(options.root, 'out'))
    for (const name of ['storybook', 'storybook-review']) {
      const dir = join(options.root, 'out', name)
      mkdirSync(dir)
      writeFileSync(join(dir, 'index.json'), '{}')
    }
    packReleaseJavascript(options)
    writeFileSync(join(options.root, 'out', 'stale.js'), 'old')
    restoreReleaseJavascript(options)
    expect(javascriptInventory(join(options.root, 'out'))).toEqual(before)
  })

  it.each(['sourceSha', 'version', 'packageManager', 'identity'])(
    'rejects a different %s before replacing the current build',
    (field) => {
      const options = fixture()
      packReleaseJavascript(options)
      expect(() =>
        restoreReleaseJavascript({
          ...options,
          configuration: { ...configuration, [field]: 'different' }
        })
      ).toThrow('JavaScript build configuration differs')
      expect(readFileSync(join(options.root, 'out', 'main', 'index.js'), 'utf8')).toBe(
        'main/index.js'
      )
    }
  )

  it('rejects a damaged archive before replacing the current build', () => {
    const options = fixture()
    packReleaseJavascript(options)
    writeFileSync(join(options.artifactDir, 'release-javascript.tar.gz'), 'damaged')
    expect(() => restoreReleaseJavascript(options)).toThrow('JavaScript archive differs')
    expect(readFileSync(join(options.root, 'out', 'main', 'index.js'), 'utf8')).toBe(
      'main/index.js'
    )
  })

  it('rejects a file inventory that no longer describes the archive', () => {
    const options = fixture()
    const manifest = packReleaseJavascript(options)
    manifest.files[0].sha256 = 'c'.repeat(64)
    writeFileSync(join(options.artifactDir, 'manifest.json'), JSON.stringify(manifest))
    expect(() => restoreReleaseJavascript(options)).toThrow('JavaScript file inventory differs')
  })

  it.each([
    'addon.node',
    'local-modules/transform-react.darwin-arm64.node',
    'launcher.exe',
    'library.dll',
    'library.dylib',
    'library.so.1',
    'relay/relay.js'
  ])('keeps %s out of the portable artifact', (file) => {
    const options = fixture()
    const destination = join(options.root, 'out', file)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, 'host output')
    expect(() => packReleaseJavascript(options)).toThrow(/native binary|host output/)
  })

  it('rejects an extensionless host artifact staged next to the compiler', () => {
    const options = fixture()
    writeFileSync(join(options.root, 'out', 'local-modules', 'native'), 'host output')
    expect(() => packReleaseJavascript(options)).toThrow(
      'JavaScript artifact contains unexpected compiler output: local-modules/native'
    )
  })

  it.skipIf(false)('rejects symlinks instead of following files outside the build', () => {
    const options = fixture()
    symlinkSync(
      join(options.root, 'out', 'main', 'index.js'),
      join(options.root, 'out', 'linked.js')
    )
    expect(() => packReleaseJavascript(options)).toThrow('contains a symlink')
  })

  it.each([
    'preload/index.js',
    'local-modules/compiler.cjs',
    'main/local-module-worker-entry.js',
    'renderer/local-popout.html'
  ])('refuses incomplete build output without %s', (file) => {
    const options = fixture()
    rmSync(join(options.root, 'out', file))
    expect(() => packReleaseJavascript(options)).toThrow(`Missing JavaScript output: ${file}`)
  })

  it('classifies stable and suffixed RC versions and rejects other tag families', () => {
    expect(releaseBuildIdentity('v1.2.3')).toBe('stable')
    expect(releaseBuildIdentity('v1.2.3-rc.4.perf')).toBe('rc')
    expect(() => releaseBuildIdentity('mobile-v1.2.3')).toThrow('Invalid desktop release tag')
  })
})
