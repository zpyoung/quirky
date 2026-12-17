import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readSources, rescan, resolveSelection } from './selection'

let fixture: string

beforeEach(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'quirky-local-module-selection-'))
})

afterEach(async () => {
  await rm(fixture, { recursive: true, force: true })
})

async function put(root: string, id: string, contents: string | Buffer): Promise<string> {
  const path = join(root, id)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, contents)
  return path
}

describe('local module selection', () => {
  it('normalizes overlapping paths to one ID and reads only selected source trees', async () => {
    const root = join(fixture, 'folder')
    const renderer = 'src/renderer/src/components/Button.tsx'
    const shared = 'src/shared/asset.png'
    const main = 'src/main/logic.ts'
    const asset = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    await put(root, renderer, 'export const Button = 1')
    await put(root, shared, asset)
    await put(root, main, 'export const main = 2')
    await put(root, 'src/renderer/fixture.ts', 'not first party')
    await put(root, 'src/main/node_modules/dependency/index.ts', 'not first party')
    await put(root, 'config/fixture.ts', 'not first party')

    const selection = await resolveSelection({
      cwd: root,
      selectors: [`./${renderer}`, 'src/renderer/src/components/', "'**/*.{tsx,ts,png}'"]
    })

    expect(selection.root).toBe(await realpath(root))
    expect(selection.files.map(({ id }) => id)).toEqual([main, renderer, shared])
    await expect(readSources(selection)).resolves.toEqual({
      [renderer]: 'export const Button = 1',
      [shared]: asset.toString('base64'),
      [main]: 'export const main = 2'
    })
  })

  it('reads SVG assets as text and encodes binary assets even if their bytes are valid UTF-8', async () => {
    const svgId = 'src/shared/icon.svg'
    const binaryId = 'src/shared/payload.bin'
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>Café</title></svg>'
    await put(fixture, svgId, svg)
    await put(fixture, binaryId, 'ABC')

    const selection = await resolveSelection({ cwd: fixture, selectors: [svgId, binaryId] })
    await expect(readSources(selection)).resolves.toEqual({ [svgId]: svg, [binaryId]: 'QUJD' })
  })

  it.each([
    ['malformed UTF-8', Buffer.from([0xc3, 0x28, 0x61])],
    ['a NUL byte', Buffer.from('export default 1\0')]
  ])('rejects source code containing %s when reading the previewed selection', async (_, bytes) => {
    const id = 'src/shared/source.js'
    await put(fixture, id, bytes)

    const selection = await resolveSelection({ cwd: fixture, selectors: [id] })
    await expect(readSources(selection)).rejects.toThrow(/UTF-8 text/)
  })

  it('infers the enclosing linked worktree instead of conflating same-named roots', async () => {
    const left = join(fixture, 'left', 'checkout')
    const right = join(fixture, 'right', 'checkout')
    const id = 'src/shared/example.ts'
    await put(left, '.git', 'gitdir: /metadata/worktrees/left\n')
    await put(right, '.git', 'gitdir: /metadata/worktrees/right\n')
    await put(left, id, 'left')
    await put(right, id, 'right')

    const a = await resolveSelection({ cwd: join(left, 'src/shared'), selectors: ['example.ts'] })
    const b = await resolveSelection({ cwd: left, root: right, selectors: [id] })
    expect(a.root).toBe(await realpath(left))
    expect(b.root).toBe(await realpath(right))
    expect(a.rootIdentity).not.toEqual(b.rootIdentity)
    await expect(readSources(a)).resolves.toEqual({ [id]: 'left' })
    await expect(readSources(b)).resolves.toEqual({ [id]: 'right' })
  })

  it('keeps empty scopes and follows renames only within the approved patterns', async () => {
    const oldId = 'src/shared/feature/old.ts'
    const newId = 'src/shared/feature/new.ts'
    const preview = await resolveSelection({
      cwd: fixture,
      selectors: ['src/shared/feature/**/*.ts', 'src/main/future/']
    })
    expect(preview.files).toEqual([])

    const oldFile = await put(fixture, oldId, 'version 1')
    const selected = await rescan(preview)
    expect(selected.files.map(({ id }) => id)).toEqual([oldId])
    await rename(oldFile, join(fixture, newId))
    await expect(readSources(selected)).rejects.toThrow(/disappeared or changed/)
    await put(fixture, 'src/main/future/example.ts', 'main')
    await put(fixture, 'src/shared/feature/asset.css', 'outside the glob')
    await expect(readSources(await rescan(selected))).resolves.toEqual({
      'src/main/future/example.ts': 'main',
      [newId]: 'version 1'
    })
  })

  it('does not reinterpret an approved exact file as an entire directory', async () => {
    const id = 'src/shared/selected.ts'
    const selected = await resolveSelection({ cwd: fixture, selectors: [id] })
    await put(fixture, `${id}/unexpected.ts`, 'not granted')
    expect((await rescan(selected)).files).toEqual([])
  })

  it('rejects replacement of a scanned file even when its path and size match', async () => {
    const id = 'src/shared/selected.ts'
    const path = await put(fixture, id, 'old')
    const selected = await resolveSelection({ cwd: fixture, selectors: [id] })
    await rename(path, `${path}.old`)
    await writeFile(path, 'new')

    await expect(readSources(selected)).rejects.toThrow(/changed identity/)
    await expect(readSources(await rescan(selected))).resolves.toEqual({ [id]: 'new' })
  })

  it('pins a canonical root and rejects a missing or replaced directory', async () => {
    const root = join(fixture, 'checkout')
    const id = 'src/shared/selected.ts'
    await put(root, id, 'old')
    await symlink(root, join(fixture, 'alias'))
    const selected = await resolveSelection({ cwd: fixture, root: 'alias', selectors: [id] })
    expect(selected.root).toBe(await realpath(root))

    await rename(root, join(fixture, 'moved'))
    await expect(rescan(selected)).rejects.toThrow(/root disappeared or changed identity/)
    await expect(resolveSelection({ cwd: fixture, root, selectors: [id] })).rejects.toThrow()
    await put(root, id, 'new')
    await expect(rescan(selected)).rejects.toThrow(/root disappeared or changed identity/)
    await expect(readSources(selected)).rejects.toThrow(/root disappeared or changed identity/)
  })

  it('never traverses symlink entries or accepts a symlink in place of a scanned file', async () => {
    const root = join(fixture, 'checkout')
    const outside = join(fixture, 'outside')
    const id = 'src/shared/module/selected.ts'
    const path = await put(root, id, 'inside')
    await put(outside, 'selected.ts', 'secret')
    const linkedDir = join(root, 'src/shared/linked')
    await symlink(outside, linkedDir)

    await expect(
      resolveSelection({ cwd: root, selectors: ['src/shared/linked/*.ts'] })
    ).rejects.toThrow(/symlink/)
    const selected = await resolveSelection({ cwd: root, selectors: ['src/shared/'] })
    expect(selected.files.map((file) => file.id)).toEqual([id])

    await rename(dirname(path), join(root, 'displaced'))
    await symlink(outside, dirname(path))
    await expect(readSources(selected)).rejects.toThrow(/symlink/)
    expect((await rescan(selected)).files).toEqual([])
  })

  it('rejects traversal, out-of-scope paths and non-local selectors', async () => {
    await put(fixture, 'src/shared/example.ts', 'ok')
    for (const selector of [
      'src/shared/../main/file.ts',
      'config/fixture.ts',
      'src/renderer/fixture.ts',
      '/src/shared/a.ts',
      '//server/checkout/src/shared/example.ts',
      'file:///src/shared/example.ts',
      'src\\shared\\example.ts',
      "'src/shared\\*.ts'"
    ]) {
      await expect(resolveSelection({ cwd: fixture, selectors: [selector] })).rejects.toThrow()
    }
  })

  it('selects host-target sources and root manifests but never secrets, generated output or dependencies', async () => {
    const admitted = [
      'src/main/logic.ts',
      'src/preload/index.ts',
      'src/cli/main.ts',
      'mobile/app/index.tsx',
      'mobile/src/store.ts',
      'mobile/modules/shell/ios/Bridge.swift',
      'native/quirky-sidecar/src/main.rs',
      'package.json',
      'pnpm-lock.yaml'
    ]
    const excluded = [
      'native/quirky-sidecar/target/debug/out.rs',
      'mobile/modules/shell/ios/Pods/Pods.swift',
      'native/quirky-sidecar/.env',
      'src/main/server.pem',
      'src/preload/signing.key',
      'src/cli/node_modules/dep/index.ts'
    ]
    for (const id of [...admitted, ...excluded]) {
      await put(fixture, id, 'x')
    }
    await put(fixture, 'README.md', 'not source')
    await put(fixture, 'mobile/package.json', 'not the root manifest')

    const selection = await resolveSelection({
      cwd: fixture,
      selectors: [
        'src/main/',
        'src/preload/',
        'src/cli/',
        'mobile/app/',
        'mobile/src/',
        'mobile/modules/',
        'native/',
        'package.json',
        'pnpm-lock.yaml'
      ]
    })
    expect(selection.files.map(({ id }) => id)).toEqual(admitted.toSorted())

    for (const selector of [
      'native/quirky-sidecar/.env',
      'src/main/server.pem',
      'src/cli/node_modules/dep/index.ts',
      'native/quirky-sidecar/target/debug/out.rs',
      'README.md',
      'mobile/package.json',
      'mobile/',
      '../package.json'
    ]) {
      await expect(resolveSelection({ cwd: fixture, selectors: [selector] })).rejects.toThrow()
    }
  })

  it('rejects remote hosts and network or URL paths before scanning', async () => {
    const selectors = ['src/shared/']
    await expect(resolveSelection({ cwd: fixture, hostId: 'ssh:b', selectors })).rejects.toThrow(
      /remote host/
    )
    for (const path of [
      '//server/checkout',
      '\\\\server\\checkout',
      'smb://server/checkout',
      `file://${fixture}`
    ]) {
      await expect(resolveSelection({ cwd: path, selectors })).rejects.toThrow(
        /native local folder/
      )
      await expect(resolveSelection({ cwd: fixture, root: path, selectors })).rejects.toThrow(
        /native local folder/
      )
    }
  })

  it('rejects oversized sparse files during preview and growth after the preview', async () => {
    const id = 'src/shared/large.bin'
    const path = await put(fixture, id, 'x')
    const selected = await resolveSelection({ cwd: fixture, selectors: [id] })
    await truncate(path, 64 * 1024 * 1024 + 1)

    await expect(readSources(selected)).rejects.toThrow(/changed identity or size/)
    await expect(resolveSelection({ cwd: fixture, selectors: [id] })).rejects.toThrow(/byte limit/)
  })
})
