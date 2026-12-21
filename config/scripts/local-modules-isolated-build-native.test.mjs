import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_BUILD_BUNDLE_ID, sha256Hex } from './local-modules-isolated-build.mjs'
import {
  normalizeEntitlements,
  rebuildNativeTargets,
  selectNativeTargets
} from './local-modules-isolated-build-native.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'qlb-native-'))
  roots.push(dir)
  return dir
}

function writeTree(root, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
}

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
