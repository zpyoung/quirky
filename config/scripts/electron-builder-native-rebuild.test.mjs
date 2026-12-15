import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  buildNativeRebuildArgs,
  runElectronBuilderNativeRebuild
} = require('./electron-builder-native-rebuild.cjs')

describe('electron-builder native rebuild hook', () => {
  it('passes the target platform and arch to Quirky native rebuild script', () => {
    expect(
      buildNativeRebuildArgs(
        { platform: { nodeName: 'darwin' }, arch: 'arm64' },
        { hostPlatform: 'darwin', hostArch: 'arm64', environment: {} }
      )
    ).toEqual([
      'config/scripts/rebuild-native-deps.mjs',
      '--platform=darwin',
      '--arch=arm64',
      '--force'
    ])
  })

  it.each([
    { arch: 'x64', hostPlatform: 'darwin', hostArch: 'arm64' },
    { arch: 'universal', hostPlatform: 'darwin', hostArch: 'arm64' },
    { arch: 'arm64', hostPlatform: 'darwin', hostArch: 'x64' },
    { arch: 'arm64', hostPlatform: 'linux', hostArch: 'arm64' }
  ])('rejects a macOS $arch rebuild on $hostPlatform-$hostArch', ({ arch, ...runtime }) => {
    expect(() =>
      buildNativeRebuildArgs({ platform: { nodeName: 'darwin' }, arch }, runtime)
    ).toThrow(/requires Apple silicon/i)
  })

  it('returns false so electron-builder skips its optional module rebuild pass', () => {
    const calls = []
    const result = runElectronBuilderNativeRebuild(
      {
        platform: { nodeName: 'linux' },
        arch: 'arm64'
      },
      (...args) => calls.push(args)
    )

    expect(result).toBe(false)
    expect(calls).toEqual([
      [
        process.execPath,
        ['config/scripts/rebuild-native-deps.mjs', '--platform=linux', '--arch=arm64', '--force'],
        expect.objectContaining({ stdio: 'inherit' })
      ]
    ])
  })

  it('reuses a prepared native runtime only for the host target', () => {
    const runtime = {
      environment: { QUIRKY_REUSE_PREPARED_NATIVE_RUNTIME: '1' },
      hostPlatform: 'linux',
      hostArch: 'x64'
    }

    expect(
      buildNativeRebuildArgs(
        {
          platform: { nodeName: 'linux' },
          arch: 'x64'
        },
        runtime
      )
    ).toEqual(['config/scripts/rebuild-native-deps.mjs', '--platform=linux', '--arch=x64'])
    expect(
      buildNativeRebuildArgs(
        {
          platform: { nodeName: 'linux' },
          arch: 'arm64'
        },
        runtime
      )
    ).toContain('--force')
  })

  it('rejects incomplete electron-builder contexts', () => {
    expect(() => buildNativeRebuildArgs({ arch: 'x64' })).toThrow(/platform/)
    expect(() => buildNativeRebuildArgs({ platform: { nodeName: 'linux' } })).toThrow(/arch/)
  })
})
