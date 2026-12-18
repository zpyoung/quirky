import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LocalCliBuildManifest } from '../../shared/local-modules/cli-build'
import { computeLocalCliBuildId } from './build-id'
import { materializeLocalCliWrapper } from './wrapper-materializer'

function manifestFor(
  overlays = [{ id: 'src/a.ts', digest: 'a'.repeat(64) }]
): LocalCliBuildManifest {
  return {
    buildId: computeLocalCliBuildId(overlays, '1.0.0'),
    installedVersion: '1.0.0',
    protocols: [1],
    overlays,
    targetInstance: 'desktop-abc123'
  }
}

describe('materializeLocalCliWrapper', () => {
  let root: string
  let outDir: string
  let bundlePath: string
  let installedCliPath: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'local-cli-build-'))
    outDir = join(root, 'out')
    mkdirSync(join(outDir, 'cli'), { recursive: true })
    bundlePath = join(outDir, 'cli', 'index.js')
    writeFileSync(bundlePath, '')
    mkdirSync(join(root, 'installed'))
    installedCliPath = join(root, 'installed', 'quirky')
    writeFileSync(installedCliPath, 'installed')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function materialize(overrides: Partial<Parameters<typeof materializeLocalCliWrapper>[0]> = {}) {
    return materializeLocalCliWrapper({
      outDir,
      manifest: manifestFor(),
      bundlePath,
      nodePath: '/usr/local/bin/node',
      installedCliPath,
      pathEnv: '/usr/bin',
      ...overrides
    })
  }

  it('writes a versioned executable wrapper that passes its manifest', () => {
    const manifest = manifestFor()
    const { wrapperPath, manifestPath } = materialize()
    expect(wrapperPath.endsWith(`/bin/quirky-local-${manifest.buildId.slice(0, 12)}`)).toBe(true)
    expect(statSync(wrapperPath).mode & 0o111).not.toBe(0)
    const script = readFileSync(wrapperPath, 'utf8')
    expect(script).toContain(manifestPath)
    expect(script).toContain('--local-build-manifest')
    expect(readFileSync(installedCliPath, 'utf8')).toBe('installed')
  })

  it('rewrites its own wrapper on a repeat build', () => {
    materialize()
    expect(() => materialize()).not.toThrow()
  })

  it('refuses a manifest whose buildId does not match its overlays', () => {
    const manifest = { ...manifestFor(), buildId: 'f'.repeat(64) }
    expect(() => materialize({ manifest })).toThrow(/buildId/)
  })

  it('refuses an output bin directory that is on PATH, including through a symlink', () => {
    mkdirSync(join(outDir, 'bin'))
    expect(() => materialize({ pathEnv: `/usr/bin:${join(outDir, 'bin')}` })).toThrow(/PATH/)
    const link = join(root, 'link')
    symlinkSync(join(outDir, 'bin'), link)
    expect(() => materialize({ pathEnv: link })).toThrow(/PATH/)
  })

  it('refuses to write next to the installed CLI', () => {
    expect(() =>
      materialize({ outDir: join(root, 'installed'), bundlePath: installedCliPath })
    ).toThrow(/installed/)
    mkdirSync(join(root, 'installed', 'bin'))
    expect(() =>
      materialize({
        installedCliPath: join(root, 'installed', 'bin', 'quirky'),
        outDir: join(root, 'installed'),
        bundlePath: installedCliPath
      })
    ).toThrow(/installed/)
  })

  it('refuses a bundle outside the output directory', () => {
    expect(() => materialize({ bundlePath: installedCliPath })).toThrow(/inside/)
  })

  it('refuses to overwrite a file it did not write', () => {
    const { wrapperPath } = materialize()
    writeFileSync(wrapperPath, '#!/bin/sh\necho foreign\n')
    expect(() => materialize()).toThrow(/not a local CLI wrapper/)
    expect(readFileSync(wrapperPath, 'utf8')).toContain('foreign')
  })

  it('quotes a manifest path that contains an apostrophe', () => {
    const quoted = join(outDir, "it's")
    mkdirSync(quoted)
    const nested = join(quoted, 'index.js')
    writeFileSync(nested, '')
    const { wrapperPath } = materialize({ outDir: quoted, bundlePath: nested })
    expect(readFileSync(wrapperPath, 'utf8')).toContain("it'\\''s")
  })
})
