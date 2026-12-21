import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { afterEach, describe, expect, it } from 'vitest'
import {
  javascriptInventory,
  packReleaseJavascript,
  releaseBuildIdentity,
  releaseJavascriptConfiguration,
  restoreReleaseJavascript
} from './release-javascript-artifact.mjs'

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

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'quirky-release-javascript-test-'))
  directories.push(root)
  for (const file of [
    'cli/index.js',
    'main/index.js',
    'main/local-module-worker-entry.js',
    'preload/index.js',
    'renderer/index.html',
    'renderer/local-index.html',
    'renderer/local-popout.html',
    'renderer/local-space.html',
    'local-modules/compiler.cjs',
    'local-modules/graph.json',
    'local-modules/styles.json',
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
    writeFileSync(destination, file === 'cli/index.js' ? '#!/usr/bin/env node\n' : file)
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
  const candidateEnv = {
    ...devEnv,
    QUIRKY_MODULE_CANDIDATE: '1',
    QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: sourceSha
  }
  const stockEnv = {
    ...devEnv,
    QUIRKY_MODULE_STOCK: '1',
    QUIRKY_SKIP_MODULE_COMPANION: '1',
    QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: sourceSha
  }
  return { root, env, devEnv, startupEnv, candidateEnv, stockEnv }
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

  it('marks source-bound development builds as explicit candidate bundles', () => {
    const { root, devEnv, candidateEnv } = startupConfigurationFixture()
    expect(releaseJavascriptConfiguration(root, candidateEnv)).toStrictEqual({
      ...releaseJavascriptConfiguration(root, devEnv),
      moduleCandidate: true
    })
  })

  it.each([
    [
      {
        QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY: '',
        QUIRKY_BUILD_IDENTITY: 'stable'
      },
      'requires development identity'
    ],
    [{ QUIRKY_MAIN_KEEP_NAMES: '1' }, 'must not retain main names'],
    [{ QUIRKY_SKIP_MODULE_COMPANION: '1' }, 'requires the local module companion'],
    [{ QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: '' }, 'requires its source SHA'],
    [
      { QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: 'b'.repeat(40) },
      'Release checkout differs from bundle source'
    ]
  ])('rejects a candidate bundle configured with %o', (overrides, message) => {
    const { root, candidateEnv } = startupConfigurationFixture()
    expect(() => releaseJavascriptConfiguration(root, { ...candidateEnv, ...overrides })).toThrow(
      message
    )
  })

  it('marks source-bound development builds without the companion as stock control bundles', () => {
    const { root, devEnv, stockEnv } = startupConfigurationFixture()
    expect(releaseJavascriptConfiguration(root, stockEnv)).toStrictEqual({
      ...releaseJavascriptConfiguration(root, devEnv),
      moduleStock: true
    })
  })

  it.each([
    [
      {
        QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY: '',
        QUIRKY_BUILD_IDENTITY: 'stable'
      },
      'requires development identity'
    ],
    [{ QUIRKY_MAIN_KEEP_NAMES: '1' }, 'requires the local module companion'],
    [
      { QUIRKY_MODULE_CANDIDATE: '1', QUIRKY_SKIP_MODULE_COMPANION: '' },
      'must not be a candidate or retain main names'
    ],
    [{ QUIRKY_SKIP_MODULE_COMPANION: '' }, 'must skip the local module companion'],
    [{ QUIRKY_RELEASE_JAVASCRIPT_SOURCE_SHA: '' }, 'requires its source SHA']
  ])('rejects a stock control bundle configured with %o', (overrides, message) => {
    const { root, stockEnv } = startupConfigurationFixture()
    expect(() => releaseJavascriptConfiguration(root, { ...stockEnv, ...overrides })).toThrow(
      message
    )
  })
})

describe('release JavaScript transfer', () => {
  it.each([
    ['startup', 'ordinary'],
    ['ordinary', 'startup'],
    ['candidate', 'ordinary'],
    ['ordinary', 'candidate'],
    ['candidate', 'startup'],
    ['startup', 'candidate']
  ])('refuses to restore a %s development bundle as %s', (packed, restored) => {
    const { root, devEnv, startupEnv, candidateEnv } = startupConfigurationFixture()
    const configurations = {
      ordinary: releaseJavascriptConfiguration(root, devEnv),
      startup: releaseJavascriptConfiguration(root, startupEnv),
      candidate: releaseJavascriptConfiguration(root, candidateEnv)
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

  it('moves a stock control bundle only without companion output and never as a candidate', () => {
    const { root, candidateEnv, stockEnv } = startupConfigurationFixture()
    const stock = releaseJavascriptConfiguration(root, stockEnv)
    const options = fixture()
    const out = join(options.root, 'out')
    expect(() => packReleaseJavascript({ ...options, configuration: stock })).toThrow(
      'contains companion output'
    )
    rmSync(join(out, 'local-modules'), { recursive: true })
    for (const entry of ['index', 'popout', 'space']) {
      rmSync(join(out, 'renderer', `local-${entry}.html`))
    }
    packReleaseJavascript({ ...options, configuration: stock })
    expect(() =>
      restoreReleaseJavascript({
        ...options,
        configuration: releaseJavascriptConfiguration(root, candidateEnv)
      })
    ).toThrow('JavaScript build configuration differs')
    expect(restoreReleaseJavascript({ ...options, configuration: stock }).configuration).toEqual(
      stock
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

  it('preserves hidden manifests, source maps and portable WASM while replacing stale outputs', () => {
    const options = fixture()
    const before = javascriptInventory(join(options.root, 'out'))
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

  it.skipIf(process.platform === 'win32')(
    'rejects symlinks instead of following files outside the build',
    () => {
      const options = fixture()
      symlinkSync(
        join(options.root, 'out', 'main', 'index.js'),
        join(options.root, 'out', 'linked.js')
      )
      expect(() => packReleaseJavascript(options)).toThrow('contains a symlink')
    }
  )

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
