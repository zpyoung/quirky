import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const load = createRequire(import.meta.url)
const {
  assertNoRejectedOverrides,
  classifyOverrideId,
  createOverrideResolveRequest,
  parseSelectionManifest,
  requireLocalDevForManifest
} = load('./selection-manifest.cjs')

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

describe('classifyOverrideId', () => {
  it.each([
    'mobile/app/index.tsx',
    'mobile/src/components/Button.tsx',
    'mobile/modules/audio/src/index.ts'
  ])('allows %s', (id) => {
    expect(classifyOverrideId(id).ok).toBe(true)
  })

  it.each([
    '/abs/mobile/src/a.ts',
    'mobile/src/../../etc/passwd',
    'mobile/src//a.ts',
    'src/a.ts',
    'mobile/node_modules/x/index.js',
    'mobile/assets/icon.png',
    'mobile/scripts/start.mjs'
  ])('rejects %s without flagging a native rebuild', (id) => {
    const verdict = classifyOverrideId(id)
    expect(verdict.ok).toBe(false)
    expect(verdict.requiresNativeRebuild).toBe(false)
  })

  it.each([
    'mobile/modules/audio/ios/Audio.swift',
    'mobile/modules/audio/android/src/Audio.kt',
    'mobile/src/native/Bridge.mm',
    'mobile/modules/audio/Audio.podspec',
    'mobile/modules/audio/android/src/Audio.java'
  ])('reports %s as needing a native rebuild', (id) => {
    expect(classifyOverrideId(id)).toMatchObject({ ok: false, requiresNativeRebuild: true })
  })
})

describe('parseSelectionManifest', () => {
  const digest = sha256('x')

  it('keeps valid entries and reports rejected ones', () => {
    const manifest = parseSelectionManifest(
      JSON.stringify({
        overrides: [
          { id: 'mobile/src/a.ts', root: '/work/a', digest },
          { id: 'mobile/modules/m/ios/M.swift', root: '/work/a', digest },
          { id: 'mobile/src/b.ts', root: 'relative', digest },
          { id: 'mobile/src/c.ts', root: '/work/a', digest: 'nope' }
        ]
      })
    )
    expect([...manifest.overrides.keys()]).toEqual(['mobile/src/a.ts'])
    expect(manifest.rejected.map((entry: { id: string }) => entry.id)).toEqual([
      'mobile/modules/m/ios/M.swift',
      'mobile/src/b.ts',
      'mobile/src/c.ts'
    ])
    expect(() => assertNoRejectedOverrides(manifest)).toThrow(/native rebuild required/)
  })

  it('throws on malformed JSON', () => {
    expect(() => parseSelectionManifest('{')).toThrow(/not valid JSON/)
  })
})

describe('createOverrideResolveRequest', () => {
  let repoRoot: string
  let overrideRoot: string

  beforeEach(() => {
    const base = mkdtempSync(path.join(tmpdir(), 'quirky-mobile-override-'))
    repoRoot = path.join(base, 'main')
    overrideRoot = path.join(base, 'other')
    mkdirSync(path.join(overrideRoot, 'mobile', 'src'), { recursive: true })
  })

  afterEach(() => {
    rmSync(path.dirname(repoRoot), { recursive: true, force: true })
  })

  function resolverFor(content: string, digest: string) {
    writeFileSync(path.join(overrideRoot, 'mobile', 'src', 'a.ts'), content)
    const manifest = parseSelectionManifest(
      JSON.stringify([{ id: 'mobile/src/a.ts', root: overrideRoot, digest }])
    )
    // the fallback stands in for Metro's default resolution of the project's own files
    const fallback = (_context: unknown, moduleName: string) =>
      moduleName.startsWith('node_modules:')
        ? { type: 'sourceFile', filePath: path.join(repoRoot, 'mobile', 'node_modules', 'x.js') }
        : { type: 'sourceFile', filePath: path.join(repoRoot, 'mobile', 'src', moduleName) }
    return createOverrideResolveRequest({ manifest, repoRoot, fallback })
  }

  it('redirects only the selected id to its verified file', () => {
    const resolve = resolverFor('export const a = 1', sha256('export const a = 1'))
    const redirected = resolve({}, 'a.ts', 'ios')
    expect(path.basename(redirected.filePath)).toBe('a.ts')
    expect(redirected.filePath).toContain(path.basename(overrideRoot))
    expect(resolve({}, 'b.ts', 'ios').filePath).toBe(path.join(repoRoot, 'mobile', 'src', 'b.ts'))
    expect(resolve({}, 'node_modules:x', 'ios').filePath).toContain('node_modules')
  })

  it('fails naming the file when the digest does not match', () => {
    const resolve = resolverFor('export const a = 2', sha256('something else'))
    expect(() => resolve({}, 'a.ts', 'ios')).toThrow(/a\.ts does not match its approved digest/)
  })
})

describe('requireLocalDevForManifest', () => {
  const manifest = '/tmp/manifest.json'

  it('returns undefined when no manifest is requested, whatever the variant', () => {
    expect(requireLocalDevForManifest({})).toBeUndefined()
    expect(requireLocalDevForManifest({ QUIRKY_MOBILE_VARIANT: 'local-dev' })).toBeUndefined()
  })

  it('returns the manifest path for the local-dev variant', () => {
    expect(
      requireLocalDevForManifest({
        QUIRKY_MOBILE_LOCAL_MODULES_MANIFEST: manifest,
        QUIRKY_MOBILE_VARIANT: 'local-dev'
      })
    ).toBe(manifest)
  })

  it.each([undefined, '', 'production'])(
    'throws instead of applying overrides when the variant is %j',
    (variant) => {
      expect(() =>
        requireLocalDevForManifest({
          QUIRKY_MOBILE_LOCAL_MODULES_MANIFEST: manifest,
          ...(variant === undefined ? {} : { QUIRKY_MOBILE_VARIANT: variant })
        })
      ).toThrow(/QUIRKY_MOBILE_VARIANT is not local-dev/)
    }
  )
})
