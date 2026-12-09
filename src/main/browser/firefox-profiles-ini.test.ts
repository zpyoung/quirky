import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectFirefox } from './browser-cookie-detection-types'
import { selectBrowserProfile } from './browser-cookie-detection'
import { parseFirefoxProfilesIni } from './firefox-profiles-ini'

let sandbox: string

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'quirky-firefox-ini-'))
  vi.stubEnv('HOME', sandbox)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(sandbox, { recursive: true, force: true })
})

const iniDir = (): string => join(sandbox, 'Library', 'Application Support', 'Firefox')

function makeProfile(folder: string): void {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'cookies.sqlite'), '')
}

describe('parseFirefoxProfilesIni', () => {
  it('reads relative and absolute profiles, tolerating BOM, CRLF, comments and key case', () => {
    const text = [
      '﻿; comment',
      '[General]',
      'StartWithLastProfile=1',
      '',
      '[Profile0]',
      'NAME=Work',
      'ISRELATIVE=1',
      'path=Profiles/abc.work',
      '',
      '[Profile1]',
      'Name=External',
      'IsRelative=0',
      'Path=/Volumes/data/ff-profile',
      'Default=1'
    ].join('\r\n')

    expect(parseFirefoxProfilesIni(text, '/ini')).toEqual([
      { name: 'Work', folder: '/ini/Profiles/abc.work', isDefault: false },
      { name: 'External', folder: '/Volumes/data/ff-profile', isDefault: true }
    ])
  })

  it('drops entries that traverse out of the Firefox directory or name the filesystem root', () => {
    const text = [
      '[Profile0]',
      'Name=Escape',
      'IsRelative=1',
      'Path=../../etc',
      '[Profile1]',
      'Name=Root',
      'IsRelative=0',
      'Path=/',
      '[Profile2]',
      'Name=Absolute but relative flag',
      'IsRelative=1',
      'Path=/tmp/x'
    ].join('\n')

    expect(parseFirefoxProfilesIni(text, '/ini')).toEqual([])
  })

  it('returns nothing for a malformed document', () => {
    expect(parseFirefoxProfilesIni('Name=orphan\n[Profile0', '/ini')).toEqual([])
  })
})

describe('Firefox profile discovery', () => {
  it('lists profiles registered in profiles.ini that live outside the Profiles folder', async () => {
    const managed = join(iniDir(), 'Profiles', 'abc.default-release')
    const external = join(sandbox, 'external-profile')
    makeProfile(managed)
    makeProfile(external)
    writeFileSync(
      join(iniDir(), 'profiles.ini'),
      ['[Profile0]', 'Name=Elsewhere', 'IsRelative=0', `Path=${external}`].join('\n')
    )

    const firefox = await detectFirefox()

    expect(firefox?.selectedProfile).toBe('abc.default-release')
    expect(firefox?.profiles.map((profile) => profile.name)).toEqual([
      'default-release',
      'Elsewhere'
    ])
    const elsewhere = firefox?.profiles.find((profile) => profile.name === 'Elsewhere')
    expect(elsewhere?.directory).toMatch(/^custom-[0-9a-f]{16}$/)
    if (!firefox || !elsewhere) {
      throw new Error('Expected Firefox with an external profile')
    }
    const selected = await selectBrowserProfile(firefox, elsewhere.directory)
    expect(selected?.cookiesPath).toBe(join(external, 'cookies.sqlite'))
  })

  it('refuses a profile id that discovery never produced', async () => {
    makeProfile(join(iniDir(), 'Profiles', 'abc.default-release'))
    const firefox = await detectFirefox()
    if (!firefox) {
      throw new Error('Expected Firefox')
    }

    expect(await selectBrowserProfile(firefox, 'custom-0000000000000000')).toBeNull()
  })
})
