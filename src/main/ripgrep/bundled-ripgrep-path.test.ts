import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { toBundledRipgrepPlatform } from '../../shared/bundled-ripgrep'
import {
  bundledRipgrepCommand,
  bundledRipgrepContentKey,
  resetBundledRipgrepPathCacheForTests,
  resolveBundledRipgrepPath
} from './bundled-ripgrep-path'

const originalResourcesPath = process.resourcesPath

function setResourcesPath(value: string | undefined): void {
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value })
}

describe('bundled ripgrep path', () => {
  afterEach(() => {
    setResourcesPath(originalResourcesPath)
    resetBundledRipgrepPathCacheForTests()
  })

  it('resolves the checkout binary for this host in development', () => {
    setResourcesPath(undefined)
    const command = bundledRipgrepCommand()

    expect(command).toContain(join('@vscode', 'ripgrep-universal', 'bin'))
    expect(existsSync(command)).toBe(true)
  })

  it('prefers the packaged resources copy', () => {
    const resourcesDir = mkdtempSync(join(tmpdir(), 'quirky-rg-resources-'))
    try {
      const packaged = join(resourcesDir, 'ripgrep', 'linux-x64', 'rg')
      mkdirSync(join(resourcesDir, 'ripgrep', 'linux-x64'), { recursive: true })
      writeFileSync(packaged, '')
      chmodSync(packaged, 0o755)
      setResourcesPath(resourcesDir)

      expect(resolveBundledRipgrepPath('linux-x64')).toBe(realpathSync(packaged))
    } finally {
      rmSync(resourcesDir, { recursive: true, force: true })
    }
  })

  it('names no bundled build for platforms outside the relay set', () => {
    expect(toBundledRipgrepPlatform('freebsd', 'x64')).toBeNull()
    expect(toBundledRipgrepPlatform('win32', 'ia32')).toBeNull()
  })

  it('keys the remote cache on the shipped bytes', () => {
    setResourcesPath(undefined)
    const platform = toBundledRipgrepPlatform(process.platform, process.arch)!
    const key = bundledRipgrepContentKey(platform)

    expect(key).toMatch(/^[0-9a-f]{16}$/)
    const otherPlatform = platform === 'linux-arm64' ? 'linux-x64' : 'linux-arm64'
    expect(bundledRipgrepContentKey(otherPlatform)).not.toBe(key)
  })
})
