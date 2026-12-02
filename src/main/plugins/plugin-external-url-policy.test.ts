import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decideExternalUrl } from './plugin-external-url-policy'

describe('decideExternalUrl', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plugin-url-policy-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function fileUrl(name: string, mode = 0o644): Promise<string> {
    const path = join(dir, name)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, 'x', { mode })
    return pathToFileURL(path).href
  }

  it('allows https', async () => {
    expect(await decideExternalUrl('https://example.com/a')).toEqual({
      ok: true,
      url: 'https://example.com/a'
    })
  })

  it('allows a plain PDF file', async () => {
    const url = await fileUrl('report.pdf')
    expect(await decideExternalUrl(url)).toEqual({ ok: true, url })
  })

  it('refuses a .command file', async () => {
    expect(await decideExternalUrl(await fileUrl('run.command'))).toEqual({
      ok: false,
      code: 'url_not_allowed'
    })
  })

  it('refuses ssh:', async () => {
    expect(await decideExternalUrl('ssh://host/path')).toEqual({
      ok: false,
      code: 'url_not_allowed'
    })
  })

  it('refuses a symlink that points at a .command file', async () => {
    await fileUrl('run.command')
    const link = join(dir, 'harmless.pdf')
    await symlink(join(dir, 'run.command'), link)
    expect(await decideExternalUrl(pathToFileURL(link).href)).toEqual({
      ok: false,
      code: 'url_not_allowed'
    })
  })

  it('refuses a file inside an .app bundle', async () => {
    expect(await decideExternalUrl(await fileUrl('Foo.app/Contents/Info.plist'))).toEqual({
      ok: false,
      code: 'url_not_allowed'
    })
  })

  it('refuses a file with an execute bit', async () => {
    expect(await decideExternalUrl(await fileUrl('tool.txt', 0o755))).toEqual({
      ok: false,
      code: 'url_not_allowed'
    })
  })

  it('refuses a missing file', async () => {
    expect(await decideExternalUrl(pathToFileURL(join(dir, 'nope.pdf')).href)).toEqual({
      ok: false,
      code: 'url_not_allowed'
    })
  })
})
