import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LOCAL_BUILD_APP_NAME,
  LOCAL_BUILD_BUNDLE_ID,
  RECORD_FILE,
  checkOutputDir,
  localBuildIdentity,
  parseArgs,
  readApprovedOverlays,
  runIsolatedBuild,
  sha256Hex,
  verifyBaseline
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

// a fake git that answers the three commands the script issues
function fakeGit({ head = COMMIT, status = '', files = [] } = {}) {
  const calls = []
  const exec = async (file, args) => {
    calls.push([file, ...args])
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return `${head}\n`
    }
    if (args[0] === 'rev-parse') {
      return '/baseline/.git\n'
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
  it('requires the baseline, overlay, output and plan', () => {
    expect(() => parseArgs(['--baseline', '/b'])).toThrow(/Missing --overlay/)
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
})
