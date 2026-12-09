import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, type Zippable } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { materializeVerifiedExtension } from './extension-manifest'

const publicKey = Buffer.from('verified developer SPKI')
const manifest = { name: 'Sample extension', version: '1.2.3', manifest_version: 3 }
const manifestFile = Buffer.from(JSON.stringify(manifest))
let root: string
let destination: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-verified-extension-'))
  destination = join(root, 'stage')
  await mkdir(destination, { mode: 0o700 })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function zip(entries: Zippable = {}, fields: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    zipSync({
      'manifest.json': Buffer.from(JSON.stringify({ ...manifest, ...fields })),
      ...entries
    })
  )
}

function materialize(archive: Buffer) {
  return materializeVerifiedExtension({ publicKey, archive }, destination)
}

function onlyLocalAndCentralOffsets(archive: Buffer) {
  return { local: 0, central: archive.readUInt32LE(archive.length - 6) }
}

describe('verified extension materialization', () => {
  it('materializes signed files and discloses required, optional and external access', async () => {
    const messages = Buffer.from(
      JSON.stringify({
        appName: { message: 'Example $kind$', placeholders: { kind: { content: 'extension' } } }
      })
    )
    const archive = zip(
      {
        assets: {},
        '..assets/icon.svg': Buffer.from('<svg/>'),
        'assets/worker.js': Buffer.from('chrome.runtime.getManifest()'),
        '_locales/en/messages.json': messages
      },
      {
        name: '__MSG_AppName__',
        permissions: ['storage', 'tabs', 'storage', 'https://legacy.example/*'],
        host_permissions: ['https://host.example/*', 'https://legacy.example/*'],
        content_scripts: [
          {
            matches: ['https://scripts.example/*', 'https://host.example/*'],
            js: ['assets/worker.js']
          }
        ],
        optional_permissions: ['history', 'https://legacy-optional.example/*'],
        optional_host_permissions: ['<all_urls>'],
        externally_connectable: {
          matches: ['https://allowed.example/*'],
          ids: ['*']
        },
        default_locale: 'en'
      }
    )
    await expect(materialize(archive)).resolves.toEqual({
      name: 'Example extension',
      version: '1.2.3',
      permissions: ['storage', 'tabs'],
      hostPermissions: [
        'https://host.example/*',
        'https://legacy.example/*',
        'https://scripts.example/*'
      ],
      optionalPermissions: ['history'],
      optionalHostPermissions: ['<all_urls>']
    })
    expect(await readFile(join(destination, '..assets/icon.svg'), 'utf8')).toBe('<svg/>')
    expect(await readFile(join(destination, 'assets/worker.js'), 'utf8')).toBe(
      'chrome.runtime.getManifest()'
    )
    expect(await readFile(join(destination, '_locales/en/messages.json'))).toEqual(messages)
    expect(JSON.parse(await readFile(join(destination, 'manifest.json'), 'utf8'))).toMatchObject({
      key: publicKey.toString('base64'),
      name: '__MSG_AppName__',
      optional_permissions: ['history', 'https://legacy-optional.example/*']
    })
  })

  it.each(['permissions', 'optional_permissions'])(
    'rejects native messaging in %s before staging',
    async (field) => {
      await expect(materialize(zip({}, { [field]: ['nativeMessaging'] }))).rejects.toThrow(
        'Native messaging is not supported'
      )
      expect(await readdir(destination)).toEqual([])
    }
  )
  it('accepts a standard ZIP data descriptor after a deflated manifest', async () => {
    const archive = zip()
    const { central } = onlyLocalAndCentralOffsets(archive)
    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50)
    archive.copy(descriptor, 4, 14, 26)
    archive.fill(0, 14, 26)
    archive.writeUInt16LE(archive.readUInt16LE(6) | 8, 6)
    archive.writeUInt16LE(archive.readUInt16LE(central + 8) | 8, central + 8)
    archive.writeUInt32LE(central + descriptor.length, archive.length - 6)
    const streamed = Buffer.concat([
      archive.subarray(0, central),
      descriptor,
      archive.subarray(central)
    ])
    await expect(materialize(streamed)).resolves.toMatchObject({ name: manifest.name })
  })

  it.each(['../outside', 'a/../../outside', '/outside', 'a\\outside', 'a//b'])(
    'refuses unsafe path %s before writing',
    async (path) => {
      await expect(materialize(zip({ [path]: Buffer.from('bad') }))).rejects.toThrow(
        'unsafe ZIP path'
      )
      expect(await readdir(root)).toEqual(['stage'])
      expect(await readdir(destination)).toEqual([])
    }
  )

  it.each([
    ['manifest.json/child', 'child'],
    ['MANIFEST.JSON', 'case alias'],
    ['Assets/file.txt', 'alias parent'],
    ['a/fi\u0301le', 'Unicode alias']
  ])('refuses colliding path %s before writing', async (path, content) => {
    await expect(
      materialize(
        zip({
          'assets/base.txt': Buffer.from('ok'),
          'a/fíle': Buffer.from('ok'),
          [path]: Buffer.from(content)
        })
      )
    ).rejects.toThrow('colliding ZIP paths')
    expect(await readdir(destination)).toEqual([])
  })

  it('rejects an exact duplicate member instead of choosing one copy', async () => {
    const archive = zip({ 'copy.txt': Buffer.from('original'), 'dupe.txt': Buffer.from('other') })
    const name = Buffer.from('dupe.txt')
    archive.write('copy.txt', archive.lastIndexOf(name))
    archive.write('copy.txt', archive.indexOf(name))
    await expect(materialize(archive)).rejects.toThrow('colliding ZIP paths')
    expect(await readdir(destination)).toEqual([])
  })

  it('rejects symlinks even when their contents look like an ordinary file', async () => {
    const archive = zip({ link: [Buffer.from('../outside'), { attrs: 0xa1ff0000 }] })
    await expect(materialize(archive)).rejects.toThrow('link or non-regular ZIP entry')
    expect(await readdir(destination)).toEqual([])
  })

  it('disagrees with mismatched local/central paths before writing any data', async () => {
    const archive = zip()
    archive[30] = 'z'.charCodeAt(0)
    await expect(materialize(archive)).rejects.toThrow('malformed or unsupported ZIP')
    expect(await readdir(destination)).toEqual([])
  })

  it('rejects a declared archive size above the expansion cap', async () => {
    const archive = zip()
    const { central } = onlyLocalAndCentralOffsets(archive)
    archive.writeUInt32LE(512 * 1024 * 1024 + 1, central + 24)
    await expect(materialize(archive)).rejects.toThrow('expands beyond its size limit')
    expect(await readdir(destination)).toEqual([])
  })

  it('stops inflation when actual output exceeds the declared entry size', async () => {
    const archive = zip()
    const { central, local } = onlyLocalAndCentralOffsets(archive)
    archive.writeUInt32LE(2, central + 24)
    archive.writeUInt32LE(2, local + 22)
    await expect(materialize(archive)).rejects.toThrow('expands beyond its declared size')
    expect(await readdir(destination)).toEqual([])
  })

  it('rejects an incorrect checksum even when all recorded lengths agree', async () => {
    const archive = zip()
    const { central, local } = onlyLocalAndCentralOffsets(archive)
    archive.writeUInt32LE(0, central + 16)
    archive.writeUInt32LE(0, local + 14)
    await expect(materialize(archive)).rejects.toThrow('declared size or checksum')
    expect(await readdir(destination)).toEqual([])
  })

  it('rejects a package without an exact root manifest', async () => {
    const archive = Buffer.from(zipSync({ 'nested/manifest.json': manifestFile }))
    await expect(materialize(archive)).rejects.toThrow('no root manifest.json')
    expect(await readdir(destination)).toEqual([])
  })

  it.each([
    { name: ' ' },
    { version: '..' },
    { version: '01' },
    { version: '65536' },
    { version: '0.0' },
    { manifest_version: 4 }
  ])('rejects invalid manifest metadata %j', async (fields) => {
    await expect(materialize(zip({}, fields))).rejects.toThrow('invalid manifest metadata')
    expect(await readdir(destination)).toEqual([])
  })

  it('does not allow the manifest key to contradict the signed identity', async () => {
    await expect(materialize(zip({}, { key: 'YW5vdGhlciBrZXk=' }))).rejects.toThrow(
      'does not match its signed identity'
    )
    expect(await readdir(destination)).toEqual([])
  })

  it('refuses a symlink or nonempty staging destination without clobbering it', async () => {
    const target = join(root, 'target')
    await mkdir(target, { mode: 0o700 })
    const link = join(root, 'link')
    await symlink(target, link)
    await expect(materializeVerifiedExtension({ publicKey, archive: zip() }, link)).rejects.toThrow(
      'private directory'
    )
    expect(await readdir(target)).toEqual([])
    await writeFile(join(destination, 'manifest.json'), 'existing')
    await expect(materialize(zip())).rejects.toThrow('must be empty')
    expect(await readFile(join(destination, 'manifest.json'), 'utf8')).toBe('existing')
  })
})
