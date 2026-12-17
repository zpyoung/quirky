import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { afterEach, describe, expect, it } from 'vitest'
import {
  normalizeEntitlements,
  rebuildNativeTargets,
  selectNativeTargets
} from './local-modules-isolated-build-native.mjs'
import { computeLocalCliBuildId as computeBuildIdInTs } from '../../src/cli/local-build/build-id'
import { materializeLocalCliWrapper as materializeInTs } from '../../src/cli/local-build/wrapper-materializer'
import { LocalCliBuildManifestSchema } from '../../src/shared/local-modules/cli-build'
import { LocalModuleCliInstanceSchema } from '../../src/shared/local-modules/cli-transport'
import { evaluateIsolatedBuildDependencies } from '../../src/main/local-modules/isolated-build-dependencies'
import {
  LOCAL_BUILD_APP_NAME,
  LOCAL_BUILD_BUNDLE_ID,
  RECORD_FILE,
  checkDependencyOverlays,
  checkOutputDir,
  computeLocalCliBuildId,
  evaluateDependencyPolicy,
  localBuildIdentity,
  localBuildInstance,
  materializeLocalCliWrapper,
  materializeSource,
  parseArgs,
  readApprovedOverlays,
  runIsolatedBuild,
  sha256Hex,
  verifyBaseline,
  wantsLocalCli
} from './local-modules-isolated-build.mjs'

const COMMIT = 'a'.repeat(40)
const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'qlb-'))
  roots.push(dir)
  return dir
}

function writeTree(root, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
}

// a fake git that answers the commands the script issues
function fakeGit({ head = COMMIT, status = '', files = [], shown = {} } = {}) {
  const calls = []
  const exec = async (file, args) => {
    calls.push([file, ...args])
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return `${head}\n`
    }
    if (args[0] === 'rev-parse') {
      return '/baseline/.git\n'
    }
    if (args[0] === 'show') {
      return shown[args[1].split(':')[1]]
    }
    if (args[0] === 'status') {
      return status
    }
    if (args[0] === 'ls-files') {
      return files.map((file) => `${file}\0`).join('')
    }
    throw new Error(`unexpected git ${args.join(' ')}`)
  }
  return { exec, calls }
}

function gitBaseline(files) {
  const baseline = tempDir()
  mkdirSync(path.join(baseline, '.git'))
  writeTree(baseline, files)
  return baseline
}

describe('verifyBaseline', () => {
  it('accepts a Git checkout at the installed commit whose only changes are selected', async () => {
    const baseline = gitBaseline({ 'src/a.ts': 'a' })
    const { exec } = fakeGit({ status: ' M src/a.ts\0' })
    await expect(
      verifyBaseline({ baseline, selected: new Set(['src/a.ts']), installedCommit: COMMIT, exec })
    ).resolves.toMatchObject({ kind: 'git', commit: COMMIT })
  })

  it('refuses a checkout at a different commit with a remedy', async () => {
    const baseline = gitBaseline({})
    const { exec } = fakeGit({ head: 'b'.repeat(40) })
    await expect(
      verifyBaseline({ baseline, selected: new Set(), installedCommit: COMMIT, exec })
    ).rejects.toThrow(/installed build is aaaaaaaaaaaa.*separate worktree/s)
  })

  it('refuses unselected modified files, including the new name of a rename', async () => {
    const baseline = gitBaseline({})
    const { exec } = fakeGit({ status: ' M src/a.ts\0R  src/new.ts\0src/old.ts\0' })
    await expect(
      verifyBaseline({ baseline, selected: new Set(['src/a.ts']), installedCommit: COMMIT, exec })
    ).rejects.toThrow(/src\/new\.ts, src\/old\.ts/)
  })

  it('refuses a Git baseline when the installed commit is unknown', async () => {
    const baseline = gitBaseline({})
    await expect(
      verifyBaseline({ baseline, selected: new Set(), exec: fakeGit().exec })
    ).rejects.toThrow(/--installed-commit/)
  })

  it('refuses a non-Git folder without a digest manifest', async () => {
    const baseline = tempDir()
    await expect(
      verifyBaseline({ baseline, selected: new Set(), exec: fakeGit().exec })
    ).rejects.toThrow(/digest manifest/)
  })

  it('checks a non-Git folder against the manifest except selected files', async () => {
    const baseline = tempDir()
    writeTree(baseline, { 'src/a.ts': 'a', 'src/b.ts': 'tampered' })
    const manifest = path.join(tempDir(), 'digests.json')
    writeFileSync(
      manifest,
      JSON.stringify({ files: { 'src/a.ts': sha256Hex('a'), 'src/b.ts': sha256Hex('b') } })
    )
    const input = { baseline, digestManifest: manifest, exec: fakeGit().exec }
    await expect(verifyBaseline({ ...input, selected: new Set() })).rejects.toThrow(/src\/b\.ts/)
    await expect(
      verifyBaseline({ ...input, selected: new Set(['src/b.ts']) })
    ).resolves.toMatchObject({ kind: 'digest-manifest' })
  })
})

describe('readApprovedOverlays', () => {
  it('refuses an overlay whose bytes no longer match the approved digest', () => {
    const root = tempDir()
    writeTree(root, { 'src/a.ts': 'edited after approval' })
    expect(() =>
      readApprovedOverlays([{ id: 'src/a.ts', root, digest: sha256Hex('approved') }])
    ).toThrow(/changed after it was approved/)
  })

  it('returns the bytes of a matching overlay', () => {
    const root = tempDir()
    writeTree(root, { 'src/a.ts': 'approved' })
    const [overlay] = readApprovedOverlays([
      { id: 'src/a.ts', root, digest: sha256Hex('approved') }
    ])
    expect(overlay.bytes.toString()).toBe('approved')
  })
})

describe('localBuildIdentity', () => {
  const baseEnv = {
    PATH: '/usr/bin',
    HOME: '/Users/dev',
    QUIRKY_USER_DATA_PATH: '/Users/dev/Library/Application Support/Quirky',
    QUIRKY_AGENT_HOOK_PORT: '1234',
    QUIRKY_PAIRING_CODE: 'secret'
  }

  it('uses a distinct app identity and a profile under the output directory', () => {
    const identity = localBuildIdentity({ outDir: '/o/b', planId: 'f'.repeat(64), baseEnv })
    expect(identity.appName).toBe(LOCAL_BUILD_APP_NAME)
    expect(identity.bundleId).toMatch(/\.localbuild$/)
    expect(identity.env.QUIRKY_DEV_MACOS_BUNDLE_ID).toBe(LOCAL_BUILD_BUNDLE_ID)
    expect(identity.env.QUIRKY_USER_DATA_PATH).toBe('/o/b/profile')
    expect(identity.env.QUIRKY_DEV_USER_DATA_PATH).toBe('/o/b/profile')
    expect(identity.env.QUIRKY_DEV_INSTANCE_KEY).toBe(`localbuild:${'f'.repeat(12)}`)
  })

  it('drops inherited Quirky state and production paths', () => {
    const { env } = localBuildIdentity({ outDir: '/o/b', planId: 'f'.repeat(64), baseEnv })
    expect(env.QUIRKY_AGENT_HOOK_PORT).toBeUndefined()
    expect(env.QUIRKY_PAIRING_CODE).toBeUndefined()
    expect(JSON.stringify(env)).not.toContain('Application Support')
  })

  it('forwards the reserved debugging port', () => {
    const identity = localBuildIdentity({
      outDir: '/o/b',
      planId: 'f'.repeat(64),
      ports: { cdpPort: 9444, rendererPort: 15300 },
      baseEnv
    })
    expect(identity.extraArgs).toEqual(['--remote-debugging-port=9444'])
    expect(identity.env.QUIRKY_DEV_RENDERER_PORT).toBe('15300')
  })
})

describe('checkOutputDir', () => {
  const env = { HOME: '/Users/dev' }

  it('refuses a directory inside an installed Quirky profile', () => {
    expect(() =>
      checkOutputDir('/Users/dev/Library/Application Support/Quirky/b', '/work/repo', env)
    ).toThrow(/Application Support/)
  })

  it('refuses a directory inside the baseline', () => {
    expect(() => checkOutputDir('/work/repo/out/b', '/work/repo', env)).toThrow(
      /outside the baseline/
    )
  })

  it('refuses a path too long for runtime sockets', () => {
    expect(() => checkOutputDir(`/tmp/${'d'.repeat(80)}`, '/work/repo', env)).toThrow(/too long/)
  })
})

describe('parseArgs', () => {
  const required = ['--baseline', '/b', '--overlay', '/o', '--out', '/out', '--plan', 'p']

  it('enables the web projection only with --web', () => {
    expect(parseArgs(required).web).toBe(false)
    expect(parseArgs([...required, '--web']).web).toBe(true)
  })

  it('collects repeated dependency approvals', () => {
    const options = parseArgs([
      ...required,
      '--approve-dependency',
      'left-pad@1.3.0',
      '--approve-dependency',
      '@scope/pkg'
    ])
    expect(options.approvedDependencies).toEqual(['left-pad@1.3.0', '@scope/pkg'])
  })

  it('refuses a dependency approval that is not a package name', () => {
    expect(() => parseArgs([...required, '--approve-dependency', '../evil'])).toThrow(
      /--approve-dependency needs/
    )
  })

  it('rebuilds native targets only when asked', () => {
    expect(parseArgs(required).native).toBe(false)
    expect(parseArgs([...required, '--native']).native).toBe(true)
  })

  it('requires the baseline, overlay, output and plan', () => {
    expect(() => parseArgs(['--baseline', '/b'])).toThrow(/Missing --overlay/)
  })
})

function lockfile(packages) {
  const lines = ["lockfileVersion: '9.0'", '', 'packages:', '']
  for (const pkg of packages) {
    lines.push(`  '${pkg.key}':`, '    resolution: {integrity: sha512-x}')
    if (pkg.requiresBuild) {
      lines.push('    requiresBuild: true')
    }
  }
  lines.push('', 'snapshots:', '')
  for (const pkg of packages) {
    lines.push(`  '${pkg.key}': {}`)
  }
  return lines.join('\n')
}

const BASE_PACKAGES = [{ key: 'react@19.2.0' }, { key: 'lodash@4.17.21' }, { key: 'vite@7.0.0' }]
const BASE_DEPS = { react: '19.2.0', lodash: '4.17.21', vite: '7.0.0' }
const BASE_LOCK = lockfile(BASE_PACKAGES)
const BASE_MANIFEST = JSON.stringify({ dependencies: BASE_DEPS })

const POLICY_CASES = {
  identical: {},
  'approved pure addition': {
    packages: [...BASE_PACKAGES, { key: 'left-pad@1.3.0' }],
    deps: { ...BASE_DEPS, 'left-pad': '1.3.0' },
    approved: ['left-pad']
  },
  'unapproved addition': {
    packages: [...BASE_PACKAGES, { key: 'left-pad@1.3.0' }],
    deps: { ...BASE_DEPS, 'left-pad': '1.3.0' }
  },
  'unpinned addition': {
    packages: [...BASE_PACKAGES, { key: 'left-pad@1.3.0' }],
    deps: { ...BASE_DEPS, 'left-pad': '^1.3.0' },
    approved: ['left-pad@1.3.0']
  },
  'singleton bump': {
    packages: [{ key: 'react@19.3.0' }, { key: 'lodash@4.17.21' }, { key: 'vite@7.0.0' }]
  },
  'toolchain bump': {
    packages: [{ key: 'react@19.2.0' }, { key: 'lodash@4.17.21' }, { key: 'vite@7.1.0' }],
    approved: ['vite']
  },
  'native addition': {
    packages: [...BASE_PACKAGES, { key: 'sharp@0.33.0', requiresBuild: true }],
    approved: ['sharp']
  },
  'lifecycle script change': { extra: { scripts: { postinstall: 'node steal.js' } } },
  'duplicate version': {
    packages: [...BASE_PACKAGES, { key: 'lodash@4.17.20' }],
    approved: ['lodash']
  }
}

function policyInputs({ packages = BASE_PACKAGES, deps = BASE_DEPS, extra = {}, approved = [] }) {
  return {
    installed: { packageJson: BASE_MANIFEST, lockfile: BASE_LOCK },
    candidate: {
      packageJson: JSON.stringify({ dependencies: deps, ...extra }),
      lockfile: lockfile(packages)
    },
    approvedAdditions: approved
  }
}

describe('evaluateDependencyPolicy', () => {
  it.each(Object.entries(POLICY_CASES))(
    'matches the TypeScript evaluator for %s',
    (_name, scenario) => {
      const inputs = policyInputs(scenario)
      expect(evaluateDependencyPolicy({ ...inputs, parseYaml })).toEqual(
        evaluateIsolatedBuildDependencies(inputs)
      )
    }
  )

  it('blocks a candidate lockfile that cannot be parsed', () => {
    const inputs = policyInputs({})
    inputs.candidate.lockfile = 'packages: [unterminated'
    const verdict = evaluateDependencyPolicy({ ...inputs, parseYaml })
    expect(verdict.allowed).toBe(false)
    expect(verdict).toEqual(evaluateIsolatedBuildDependencies(inputs))
  })
})

describe('checkDependencyOverlays', () => {
  const baseline = '/baseline'
  const verified = { kind: 'git', commit: COMMIT }
  const exec = async (_file, args) => (args[1].endsWith('package.json') ? BASE_MANIFEST : BASE_LOCK)
  const overlay = (id, text) => ({ id, bytes: Buffer.from(text) })

  it('ignores overlays that do not touch dependency files', async () => {
    await expect(
      checkDependencyOverlays({ overlays: [overlay('src/a.ts', 'x')], baseline, verified, exec })
    ).resolves.toEqual({ additions: [] })
  })

  it('returns approved additions so they can be installed', async () => {
    const inputs = policyInputs(POLICY_CASES['approved pure addition'])
    await expect(
      checkDependencyOverlays({
        overlays: [
          overlay('package.json', inputs.candidate.packageJson),
          overlay('pnpm-lock.yaml', inputs.candidate.lockfile)
        ],
        baseline,
        verified,
        approvedDependencies: ['left-pad'],
        exec
      })
    ).resolves.toEqual({ additions: [{ name: 'left-pad', version: '1.3.0' }] })
  })

  it('refuses an unapproved addition with a remedy', async () => {
    const inputs = policyInputs(POLICY_CASES['unapproved addition'])
    await expect(
      checkDependencyOverlays({
        overlays: [
          overlay('package.json', inputs.candidate.packageJson),
          overlay('pnpm-lock.yaml', inputs.candidate.lockfile)
        ],
        baseline,
        verified,
        exec
      })
    ).rejects.toThrow(/left-pad@1\.3\.0 is not approved.*Revert package\.json/u)
  })

  it('refuses a lifecycle script change in package.json alone', async () => {
    const inputs = policyInputs(POLICY_CASES['lifecycle script change'])
    await expect(
      checkDependencyOverlays({
        overlays: [overlay('package.json', inputs.candidate.packageJson)],
        baseline,
        verified,
        exec
      })
    ).rejects.toThrow(/postinstall/u)
  })

  it('reads a non-Git baseline from disk', async () => {
    const dir = tempDir()
    writeTree(dir, { 'package.json': BASE_MANIFEST, 'pnpm-lock.yaml': BASE_LOCK })
    await expect(
      checkDependencyOverlays({
        overlays: [overlay('package.json', BASE_MANIFEST)],
        baseline: dir,
        verified: { kind: 'digest-manifest', files: [] },
        exec: async () => {
          throw new Error('git must not run')
        }
      })
    ).resolves.toEqual({ additions: [] })
  })
})

describe('runIsolatedBuild', () => {
  function setup(overlayText = 'approved') {
    const baseline = gitBaseline({ 'package.json': '{}', 'src/a.ts': 'old', 'src/keep.ts': 'keep' })
    const root = tempDir()
    writeTree(root, { 'src/a.ts': overlayText })
    const out = path.join(tempDir(), 'out')
    const manifest = path.join(tempDir(), 'overlay.json')
    writeFileSync(
      manifest,
      JSON.stringify([{ id: 'src/a.ts', root, digest: sha256Hex('approved') }])
    )
    const options = {
      baseline,
      overlay: manifest,
      out,
      plan: 'c'.repeat(64),
      installedCommit: COMMIT,
      launch: true
    }
    return { options, out }
  }

  function deps(git) {
    const runs = []
    const launches = []
    return {
      runs,
      launches,
      deps: {
        exec: git.exec,
        run: async (command, args, { env }) => {
          runs.push({ command, args, env })
          return 0
        },
        report: () => {},
        spawnDetached: (command, args, { env }) => {
          launches.push({ args, env })
          return 4321
        },
        env: { PATH: '/usr/bin', HOME: '/Users/dev' },
        now: () => '2026-12-17T00:00:00.000Z',
        resolvePorts: async () => ({ cdpPort: 9444, rendererPort: null }),
        // os tmpdir paths on macOS already exceed the real socket budget
        maxProfilePath: 1000
      }
    }
  }

  it('materializes the approved overlay, builds, launches and records the run', async () => {
    const { options, out } = setup()
    const {
      deps: injected,
      runs,
      launches
    } = deps(fakeGit({ files: ['package.json', 'src/a.ts', 'src/keep.ts'] }))
    const record = await runIsolatedBuild(options, injected)

    expect(readFileSync(path.join(out, 'source/src/a.ts'), 'utf8')).toBe('approved')
    expect(readFileSync(path.join(out, 'source/src/keep.ts'), 'utf8')).toBe('keep')
    expect(runs.length).toBeGreaterThan(0)
    expect(runs.every(({ env }) => env.QUIRKY_USER_DATA_PATH === path.join(out, 'profile'))).toBe(
      true
    )
    expect(launches[0].args).toContain('--remote-debugging-port=9444')
    expect(record).toMatchObject({
      planId: options.plan,
      baselineCommit: COMMIT,
      overlays: ['src/a.ts'],
      pid: 4321
    })
    expect(JSON.parse(readFileSync(path.join(out, RECORD_FILE), 'utf8')).profileDir).toBe(
      path.join(out, 'profile')
    )
  })

  it('projects the web bundle after the renderer build only when asked', async () => {
    const files = ['package.json', 'src/a.ts', 'src/keep.ts']
    const { options } = setup()
    const plain = deps(fakeGit({ files }))
    const withoutWeb = await runIsolatedBuild({ ...options, launch: false }, plain.deps)
    expect(plain.runs.some(({ args }) => args.includes('build:web-from-renderer'))).toBe(false)
    expect(withoutWeb).not.toHaveProperty('webBundle')

    const second = setup()
    const web = deps(fakeGit({ files }))
    const projecting = {
      ...web.deps,
      // the real projection writes out/web inside the materialized source
      run: async (command, args, { cwd }) => {
        web.runs.push({ command, args })
        if (args.includes('build:web-from-renderer')) {
          mkdirSync(path.join(cwd, 'out/web'), { recursive: true })
          writeFileSync(path.join(cwd, 'out/web/index.html'), '<html></html>')
        }
        return 0
      }
    }
    const record = await runIsolatedBuild(
      { ...second.options, launch: false, web: true },
      projecting
    )

    const order = web.runs.map(({ args }) => args.join(' '))
    expect(order.findIndex((step) => step.includes('run-electron-vite-build'))).toBeLessThan(
      order.findIndex((step) => step.includes('build:web-from-renderer'))
    )
    expect(record.webBundle).toBe(path.join(second.out, 'source/out/web'))
    expect(JSON.parse(readFileSync(path.join(second.out, RECORD_FILE), 'utf8')).webBundle).toBe(
      record.webBundle
    )
  })

  it('refuses a web build whose projection leaves no index.html', async () => {
    const { options } = setup()
    const { deps: injected } = deps(fakeGit({ files: ['package.json', 'src/a.ts', 'src/keep.ts'] }))
    await expect(
      runIsolatedBuild({ ...options, launch: false, web: true }, injected)
    ).rejects.toThrow(/index\.html/)
  })

  it('accepts a fresh output directory that only holds the overlay manifest', async () => {
    const { options, out } = setup()
    mkdirSync(out, { recursive: true })
    writeFileSync(path.join(out, 'overlay.json'), '[]')
    const { deps: injected } = deps(fakeGit({ files: ['package.json', 'src/a.ts'] }))
    await expect(runIsolatedBuild(options, injected)).resolves.toMatchObject({
      overlays: ['src/a.ts']
    })
  })

  it('refuses an output directory that holds other files', async () => {
    const { options, out } = setup()
    mkdirSync(out, { recursive: true })
    writeFileSync(path.join(out, 'notes.txt'), 'mine')
    const { deps: injected } = deps(fakeGit({ files: ['package.json', 'src/a.ts'] }))
    await expect(runIsolatedBuild(options, injected)).rejects.toThrow(/not empty/)
  })

  it('refuses before touching the output when an overlay changed after approval', async () => {
    const { options, out } = setup('edited later')
    const { deps: injected, runs } = deps(fakeGit({ files: ['src/a.ts'] }))
    await expect(runIsolatedBuild(options, injected)).rejects.toThrow(
      /changed after it was approved/
    )
    expect(runs).toEqual([])
    expect(() => readFileSync(path.join(out, RECORD_FILE))).toThrow()
  })

  it('refuses a dirty baseline instead of building the whole checkout', async () => {
    const { options } = setup()
    const { deps: injected, runs } = deps(fakeGit({ status: ' M src/keep.ts\0' }))
    await expect(runIsolatedBuild(options, injected)).rejects.toThrow(/src\/keep\.ts/)
    expect(runs).toEqual([])
  })

  describe('dependency overlays', () => {
    function depSetup(files) {
      const baseline = gitBaseline({ 'package.json': BASE_MANIFEST, 'pnpm-lock.yaml': BASE_LOCK })
      mkdirSync(path.join(baseline, 'node_modules'))
      const root = tempDir()
      writeTree(root, files)
      const manifest = path.join(tempDir(), 'overlay.json')
      writeFileSync(
        manifest,
        JSON.stringify(
          Object.entries(files).map(([id, text]) => ({ id, root, digest: sha256Hex(text) }))
        )
      )
      const out = path.join(tempDir(), 'out')
      const options = {
        baseline,
        overlay: manifest,
        out,
        plan: 'c'.repeat(64),
        installedCommit: COMMIT,
        approvedDependencies: [],
        launch: false
      }
      const git = fakeGit({
        files: ['package.json', 'pnpm-lock.yaml'],
        shown: { 'package.json': BASE_MANIFEST, 'pnpm-lock.yaml': BASE_LOCK }
      })
      return { options, out, git }
    }

    const ADDITION = policyInputs(POLICY_CASES['approved pure addition']).candidate

    it('refuses an unapproved dependency before creating the output', async () => {
      const { options, out, git } = depSetup({
        'package.json': ADDITION.packageJson,
        'pnpm-lock.yaml': ADDITION.lockfile
      })
      const { deps: injected, runs } = deps(git)
      await expect(runIsolatedBuild(options, injected)).rejects.toThrow(/not approved/)
      expect(runs).toEqual([])
      expect(() => readFileSync(path.join(out, RECORD_FILE))).toThrow()
    })

    it('installs approved additions without lifecycle scripts instead of linking node_modules', async () => {
      const { options, out, git } = depSetup({
        'package.json': ADDITION.packageJson,
        'pnpm-lock.yaml': ADDITION.lockfile
      })
      const { deps: injected, runs } = deps(git)
      await runIsolatedBuild({ ...options, approvedDependencies: ['left-pad'] }, injected)

      expect(runs[0]).toMatchObject({
        command: 'pnpm',
        args: ['install', '--frozen-lockfile', '--ignore-scripts']
      })
      expect(() => lstatSync(path.join(out, 'source/node_modules'))).toThrow()
    })

    it('links the baseline node_modules entries when the dependency set is unchanged', async () => {
      const { options, out, git } = depSetup({ 'package.json': BASE_MANIFEST })
      const { deps: injected, runs } = deps(git)
      await runIsolatedBuild(options, injected)

      expect(runs.every(({ args }) => args[0] !== 'install')).toBe(true)
      expect(lstatSync(path.join(out, 'source/node_modules')).isDirectory()).toBe(true)
    })

    // pnpm refuses a symlinked node_modules, so each entry is linked instead
    it('materializes node_modules as a real directory of symlinks without touching the baseline', async () => {
      const baseline = tempDir()
      writeTree(baseline, {
        'package.json': '{}',
        'src/packages/host/package.json': '{}',
        'node_modules/.pnpm/store.txt': 'store',
        'node_modules/.modules.yaml': 'layout',
        'node_modules/left-pad/index.js': 'pad',
        'src/packages/host/node_modules/dep/index.js': 'dep'
      })
      const sourceDir = path.join(tempDir(), 'source')
      const before = readdirSync(path.join(baseline, 'node_modules')).sort()

      await materializeSource({
        baseline,
        sourceDir,
        verified: {
          kind: 'digest-manifest',
          files: ['package.json', 'src/packages/host/package.json']
        },
        overlays: [],
        exec: async () => ''
      })

      for (const dir of ['node_modules', 'src/packages/host/node_modules']) {
        const linked = path.join(sourceDir, dir)
        expect(lstatSync(linked).isDirectory()).toBe(true)
        expect(lstatSync(linked).isSymbolicLink()).toBe(false)
        for (const name of readdirSync(linked)) {
          expect(lstatSync(path.join(linked, name)).isSymbolicLink()).toBe(true)
        }
      }
      expect(readdirSync(path.join(sourceDir, 'node_modules')).sort()).toEqual(before)
      expect(readFileSync(path.join(sourceDir, 'node_modules/.pnpm/store.txt'), 'utf8')).toBe(
        'store'
      )

      symlinkSync('x', path.join(sourceDir, 'node_modules/pnpm-state'))
      expect(readdirSync(path.join(baseline, 'node_modules')).sort()).toEqual(before)
    })
  })
})

const REQUIRED_ARGS = ['--baseline', '/b', '--overlay', '/o.json', '--out', '/out', '--plan', 'p']

describe('local CLI build', () => {
  const overlays = [
    { id: 'src/cli/b.ts', digest: 'b'.repeat(64) },
    { id: 'src/cli/a.ts', digest: 'a'.repeat(64) }
  ]

  function manifestFor(profileDir = '/work/out/profile') {
    return {
      buildId: computeLocalCliBuildId(overlays, '1.2.3'),
      installedVersion: '1.2.3',
      protocols: [1],
      overlays,
      targetInstance: localBuildInstance(profileDir)
    }
  }

  function outputWithBundle() {
    const outDir = tempDir()
    const bundlePath = path.join(outDir, 'source/out/cli/index.js')
    mkdirSync(path.dirname(bundlePath), { recursive: true })
    writeFileSync(bundlePath, '')
    return { outDir, bundlePath }
  }

  describe('agreement with the TypeScript materializer', () => {
    it('derives the same build id for any overlay order', () => {
      expect(computeLocalCliBuildId(overlays, '1.2.3')).toBe(computeBuildIdInTs(overlays, '1.2.3'))
      expect(computeLocalCliBuildId(overlays.toReversed(), '1.2.3')).toBe(
        computeBuildIdInTs(overlays, '1.2.3')
      )
      expect(computeLocalCliBuildId(overlays, '1.2.4')).not.toBe(
        computeBuildIdInTs(overlays, '1.2.3')
      )
    })

    it('writes the same wrapper and manifest bytes, including a path with a quote', () => {
      const manifest = manifestFor()
      expect(LocalCliBuildManifestSchema.parse(manifest)).toEqual(manifest)
      const written = []
      for (const materialize of [materializeLocalCliWrapper, materializeInTs]) {
        const outDir = path.join(tempDir(), "it's out")
        const bundlePath = path.join(outDir, 'cli.js')
        mkdirSync(outDir)
        writeFileSync(bundlePath, '')
        const result = materialize({
          outDir,
          manifest,
          bundlePath,
          nodePath: '/usr/local/bin/node',
          installedCliPath: path.join(tempDir(), 'quirky'),
          pathEnv: '/usr/bin'
        })
        written.push({
          wrapper: readFileSync(result.wrapperPath, 'utf8').replaceAll(
            realpathSync(outDir),
            '<out>'
          ),
          manifest: readFileSync(result.manifestPath, 'utf8'),
          name: path.basename(result.wrapperPath),
          mode: statSync(result.wrapperPath).mode & 0o777
        })
      }
      expect(written[0]).toEqual(written[1])
    })

    it('refuses what the TypeScript materializer refuses', () => {
      const manifest = manifestFor()
      const { outDir, bundlePath } = outputWithBundle()
      const base = {
        outDir,
        manifest,
        bundlePath,
        nodePath: '/usr/local/bin/node',
        installedCliPath: path.join(tempDir(), 'quirky'),
        pathEnv: '/usr/bin'
      }
      const cases = [
        { manifest: { ...manifest, buildId: 'f'.repeat(64) } },
        { pathEnv: path.join(outDir, 'bin') },
        { bundlePath: path.join(tempDir(), 'index.js') },
        { installedCliPath: path.join(outDir, 'bin', 'quirky') }
      ]
      for (const overrides of cases) {
        const input = { ...base, ...overrides }
        expect(() => materializeLocalCliWrapper(input)).toThrow()
        expect(() => materializeInTs(input)).toThrow()
      }
    })

    it('refuses to overwrite a file it did not write', () => {
      const { outDir, bundlePath } = outputWithBundle()
      const input = {
        outDir,
        manifest: manifestFor(),
        bundlePath,
        nodePath: '/usr/local/bin/node',
        pathEnv: '/usr/bin'
      }
      const { wrapperPath } = materializeLocalCliWrapper(input)
      writeFileSync(wrapperPath, '#!/bin/sh\necho foreign\n')
      expect(() => materializeLocalCliWrapper(input)).toThrow(/not a local CLI wrapper/)
      expect(readFileSync(wrapperPath, 'utf8')).toContain('foreign')
    })
  })

  it('derives a valid instance id from the profile directory only', () => {
    const instance = localBuildInstance('/work/a/profile')
    expect(LocalModuleCliInstanceSchema.safeParse(instance).success).toBe(true)
    expect(instance).toBe(localBuildInstance('/work/a/profile'))
    expect(instance).not.toBe(localBuildInstance('/work/b/profile'))
    expect(localBuildIdentity({ outDir: '/work/a', planId: 'c'.repeat(64) }).env).toMatchObject({
      QUIRKY_LOCAL_BUILD_INSTANCE: instance
    })
  })

  it('builds the CLI only for a src/cli overlay or an explicit request', () => {
    expect(wantsLocalCli({}, [{ id: 'src/cli/a.ts' }])).toBe(true)
    expect(wantsLocalCli({}, [{ id: 'src/main/a.ts' }])).toBe(false)
    expect(wantsLocalCli({ cli: true }, [{ id: 'src/main/a.ts' }])).toBe(true)
    expect(parseArgs(['--cli', '--installed-cli', '/bin/quirky', ...REQUIRED_ARGS])).toMatchObject({
      cli: true,
      installedCli: '/bin/quirky'
    })
  })

  describe('isolated build', () => {
    function cliSetup(id) {
      const baseline = gitBaseline({
        'package.json': JSON.stringify({ version: '1.2.3' }),
        [id]: 'old'
      })
      const root = tempDir()
      writeTree(root, { [id]: 'approved' })
      const manifest = path.join(tempDir(), 'overlay.json')
      writeFileSync(manifest, JSON.stringify([{ id, root, digest: sha256Hex('approved') }]))
      const out = path.join(tempDir(), 'out')
      return {
        out,
        options: {
          baseline,
          overlay: manifest,
          out,
          plan: 'c'.repeat(64),
          installedCommit: COMMIT,
          launch: false
        },
        git: fakeGit({ files: ['package.json', id] })
      }
    }

    function cliDeps(git, { produceBundle = true } = {}) {
      const runs = []
      return {
        runs,
        deps: {
          exec: git.exec,
          // the real build writes the bundle inside the materialized source
          run: async (command, args, { cwd }) => {
            runs.push(args.join(' '))
            if (produceBundle && args[0] === 'config/scripts/build-cli.mjs') {
              mkdirSync(path.join(cwd, 'out/cli'), { recursive: true })
              writeFileSync(path.join(cwd, 'out/cli/index.js'), '')
            }
            return 0
          },
          report: () => {},
          env: { PATH: '/usr/bin', HOME: '/Users/dev' },
          now: () => '2026-12-17T00:00:00.000Z',
          maxProfilePath: 1000
        }
      }
    }

    it('writes a versioned wrapper pinned to the build instance and records its path', async () => {
      const { options, out, git } = cliSetup('src/cli/a.ts')
      const { deps: injected, runs } = cliDeps(git)
      const record = await runIsolatedBuild(options, injected)

      expect(runs.some((step) => step.startsWith('config/scripts/build-cli.mjs'))).toBe(true)
      expect(runs.every((step) => !step.includes('build:cli'))).toBe(true)
      const manifestOverlays = [{ id: 'src/cli/a.ts', digest: sha256Hex('approved') }]
      const buildId = computeLocalCliBuildId(manifestOverlays, '1.2.3')
      expect(record.cliPath).toBe(path.join(out, 'bin', `quirky-local-${buildId.slice(0, 12)}`))
      const manifest = LocalCliBuildManifestSchema.parse(
        JSON.parse(readFileSync(record.cliManifestPath, 'utf8'))
      )
      expect(manifest).toEqual({
        buildId,
        installedVersion: '1.2.3',
        protocols: [1],
        overlays: manifestOverlays,
        targetInstance: localBuildInstance(path.join(out, 'profile'))
      })
      expect(readFileSync(record.cliPath, 'utf8')).toContain(
        `--local-build-manifest '${record.cliManifestPath}'`
      )
      expect(JSON.parse(readFileSync(path.join(out, RECORD_FILE), 'utf8')).cliPath).toBe(
        record.cliPath
      )
    })

    it('leaves the CLI alone when the overlay does not touch it', async () => {
      const { options, out, git } = cliSetup('src/main/a.ts')
      const { deps: injected, runs } = cliDeps(git)
      const record = await runIsolatedBuild(options, injected)

      expect(runs.some((step) => step.includes('build-cli.mjs'))).toBe(false)
      expect(record).not.toHaveProperty('cliPath')
      expect(() => lstatSync(path.join(out, 'bin'))).toThrow()
    })

    it('builds the CLI on request for a non-CLI overlay', async () => {
      const { options, git } = cliSetup('src/main/a.ts')
      const { deps: injected } = cliDeps(git)
      const record = await runIsolatedBuild({ ...options, cli: true }, injected)
      expect(record.cliPath).toContain('/bin/quirky-local-')
    })

    it('refuses when the build produces no bundle', async () => {
      const { options, out, git } = cliSetup('src/cli/a.ts')
      const { deps: injected } = cliDeps(git, { produceBundle: false })
      await expect(runIsolatedBuild(options, injected)).rejects.toThrow(/out\/cli\/index\.js/)
      expect(() => lstatSync(path.join(out, 'bin'))).toThrow()
    })
  })
})

describe('native targets', () => {
  const overlay = (id) => ({ id, digest: sha256Hex(id) })

  it('selects the targets an overlay touches and refuses unknown native paths', () => {
    expect(selectNativeTargets(['src/a.ts'])).toEqual([])
    expect(
      selectNativeTargets([
        'native/macos-history-swipe/binding.gyp',
        'native/socket-owner-macos/main.swift'
      ])
    ).toEqual(['macos-history-swipe', 'socket-owner-macos'])
    expect(selectNativeTargets(['native/rust-toolchain.toml'])).toEqual([
      'quirky-sidecar',
      'quirky-terminal-host'
    ])
    expect(selectNativeTargets([], true)).toContain('computer-use-macos')
    expect(() => selectNativeTargets(['native/mystery/file.c'])).toThrow(
      /no isolated rebuild recipe/
    )
  })

  it('compares entitlements regardless of order, whitespace and empty dicts', () => {
    const one = '<dict><key>b</key><true/><key>a</key><false/></dict>'
    const two = '<dict>\n<key>a</key>\n<false/>\n<key>b</key>\n<true/>\n</dict>'
    expect(normalizeEntitlements(one)).toBe(normalizeEntitlements(two))
    expect(normalizeEntitlements('<dict/>')).toBe(normalizeEntitlements(''))
    expect(normalizeEntitlements(one)).not.toBe(normalizeEntitlements('<dict/>'))
  })

  describe('rebuildNativeTargets', () => {
    function setup() {
      const baseline = tempDir()
      const sourceDir = path.join(tempDir(), 'source')
      writeTree(baseline, {
        'node_modules/electron/package.json': JSON.stringify({ version: '45.6.1' }),
        'resources/build/entitlements.computer-use.mac.plist': '<plist><dict>\n</dict></plist>'
      })
      mkdirSync(sourceDir, { recursive: true })
      const calls = []
      const entitlementsOutput = { value: '' }
      const exec = async (file, args) => {
        calls.push([file, ...args])
        if (file === '/usr/bin/lipo') {
          return 'arm64\n'
        }
        return args[0] === '-d' ? entitlementsOutput.value : ''
      }
      const base = {
        baseline,
        sourceDir,
        env: { PATH: '/usr/bin', HOME: '/Users/dev' },
        bundleId: LOCAL_BUILD_BUNDLE_ID,
        report: () => {},
        exec,
        platform: 'darwin',
        arch: 'arm64'
      }
      return { base, calls, entitlementsOutput, sourceDir }
    }

    it('does nothing when the overlay has no native source', async () => {
      const { base, calls } = setup()
      const result = await rebuildNativeTargets({
        ...base,
        options: {},
        overlays: [overlay('src/a.ts')],
        run: async () => 1
      })
      expect(result).toBeUndefined()
      expect(calls).toEqual([])
    })

    it('rebuilds an addon for the baseline Electron version and verifies its signature', async () => {
      const { base, calls, sourceDir } = setup()
      const built = []
      const result = await rebuildNativeTargets({
        ...base,
        options: {},
        overlays: [overlay('native/macos-history-swipe/history-swipe-lift.m')],
        run: async () => 1,
        buildAddon: ({ target, electronVersion }) => {
          built.push({ addon: target.addon, electronVersion })
          writeTree(sourceDir, { [target.artifact]: 'addon-bytes' })
        }
      })
      expect(built).toEqual([{ addon: 'quirky_history_swipe.node', electronVersion: '45.6.1' }])
      expect(result).toMatchObject({
        arch: 'arm64',
        electronVersion: '45.6.1',
        targets: [
          { name: 'macos-history-swipe', sha256: sha256Hex('addon-bytes'), entitlements: 'match' }
        ]
      })
      const artifact = path.join(sourceDir, 'out/native/quirky_history_swipe.node')
      expect(calls).toContainEqual(['codesign', '--force', '--sign', '-', artifact])
      expect(calls).toContainEqual(['codesign', '--verify', '--deep', '--strict', artifact])
    })

    it('runs the repo build script inside the materialized source and passes the local bundle id', async () => {
      const { base, sourceDir } = setup()
      const runs = []
      await rebuildNativeTargets({
        ...base,
        options: {},
        overlays: [overlay('native/notification-status-macos/main.swift')],
        run: async (command, args, { cwd }) => {
          runs.push({ args, cwd })
          writeTree(sourceDir, {
            'native/notification-status-macos/.build/release/quirky-notification-status': 'bin'
          })
          return 0
        }
      })
      expect(runs).toEqual([
        {
          args: [
            path.join('config', 'scripts', 'build-notification-status-macos.mjs'),
            '--bundle-id',
            LOCAL_BUILD_BUNDLE_ID
          ],
          cwd: sourceDir
        }
      ])
    })

    it('refuses with a remedy when a toolchain is missing', async () => {
      const { base } = setup()
      await expect(
        rebuildNativeTargets({
          ...base,
          exec: async () => {
            throw new Error('not found')
          },
          options: {},
          overlays: [overlay('native/quirky-sidecar/src/main.rs')],
          run: async () => 0
        })
      ).rejects.toThrow(/cargo toolchain is not installed.*rustup/)
    })

    it('refuses when the build step fails or produces nothing', async () => {
      const { base } = setup()
      const input = {
        ...base,
        options: {},
        overlays: [overlay('native/socket-owner-macos/main.swift')]
      }
      await expect(rebuildNativeTargets({ ...input, run: async () => 2 })).rejects.toThrow(
        /failed with exit code 2/
      )
      await expect(rebuildNativeTargets({ ...input, run: async () => 0 })).rejects.toThrow(
        /without producing/
      )
    })

    it('refuses when nested entitlements differ from the expected file', async () => {
      const { base, entitlementsOutput, sourceDir } = setup()
      entitlementsOutput.value = '<dict><key>com.apple.security.cs.allow-jit</key><true/></dict>'
      await expect(
        rebuildNativeTargets({
          ...base,
          options: {},
          overlays: [overlay('native/socket-owner-macos/main.swift')],
          run: async () => {
            writeTree(sourceDir, {
              'native/socket-owner-macos/.build/release/quirky-socket-owner': 'bin'
            })
            return 0
          }
        })
      ).rejects.toThrow(/Entitlements of .* differ/)
    })

    it('refuses on a host that is not Apple silicon macOS', async () => {
      const { base } = setup()
      await expect(
        rebuildNativeTargets({
          ...base,
          platform: 'linux',
          options: {},
          overlays: [overlay('native/socket-owner-macos/main.swift')],
          run: async () => 0
        })
      ).rejects.toThrow(/Apple silicon/)
    })
  })
})
