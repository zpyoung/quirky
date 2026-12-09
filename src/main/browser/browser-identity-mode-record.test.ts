import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BROWSER_IDENTITY_MODE_FILE,
  BROWSER_IDENTITY_MODE_VERSION,
  readBrowserIdentityModeRecord
} from './browser-identity-mode-record'

function makeUserData(): string {
  return mkdtempSync(join(tmpdir(), 'quirky-browser-identity-'))
}

function writeRecord(userDataPath: string, value: unknown): void {
  writeFileSync(join(userDataPath, BROWSER_IDENTITY_MODE_FILE), JSON.stringify(value), 'utf8')
}

describe('readBrowserIdentityModeRecord', () => {
  it('distinguishes missing data as the implicit default', () => {
    expect(readBrowserIdentityModeRecord(makeUserData())).toEqual({
      state: 'missing',
      appliedMode: 'native',
      configuredMode: 'native',
      explicitSelection: false,
      migrationNoticePending: false
    })
  })

  it('returns a valid configured identity', () => {
    const userDataPath = makeUserData()
    writeRecord(userDataPath, {
      version: BROWSER_IDENTITY_MODE_VERSION,
      mode: 'native',
      explicitSelection: true,
      migrationNoticePending: true
    })

    expect(readBrowserIdentityModeRecord(userDataPath)).toEqual({
      state: 'valid',
      appliedMode: 'native',
      configuredMode: 'native',
      explicitSelection: true,
      migrationNoticePending: true
    })
  })

  it('follows the default for a record nobody chose, and keeps an explicit choice', () => {
    const userDataPath = makeUserData()
    writeRecord(userDataPath, {
      version: BROWSER_IDENTITY_MODE_VERSION,
      mode: 'clean',
      explicitSelection: false,
      migrationNoticePending: true
    })
    expect(readBrowserIdentityModeRecord(userDataPath)).toMatchObject({
      appliedMode: 'native',
      configuredMode: 'native'
    })

    writeRecord(userDataPath, {
      version: BROWSER_IDENTITY_MODE_VERSION,
      mode: 'clean',
      explicitSelection: true,
      migrationNoticePending: false
    })
    expect(readBrowserIdentityModeRecord(userDataPath)).toMatchObject({
      appliedMode: 'clean',
      configuredMode: 'clean'
    })
  })

  it('falls back to the default without inventing a configured mode for corrupt data', () => {
    const userDataPath = makeUserData()
    writeFileSync(join(userDataPath, BROWSER_IDENTITY_MODE_FILE), '{not json', 'utf8')

    expect(readBrowserIdentityModeRecord(userDataPath)).toEqual({
      state: 'corrupt',
      appliedMode: 'native',
      configuredMode: null,
      explicitSelection: null,
      migrationNoticePending: null
    })
  })

  it('distinguishes a future record from corrupt data', () => {
    const userDataPath = makeUserData()
    writeRecord(userDataPath, {
      version: BROWSER_IDENTITY_MODE_VERSION + 1,
      mode: 'native',
      explicitSelection: true,
      migrationNoticePending: false
    })

    expect(readBrowserIdentityModeRecord(userDataPath)).toEqual({
      state: 'future',
      appliedMode: 'native',
      configuredMode: null,
      explicitSelection: null,
      migrationNoticePending: null
    })
  })

  it('distinguishes an unreadable record from missing data', () => {
    const userDataPath = makeUserData()
    mkdirSync(join(userDataPath, BROWSER_IDENTITY_MODE_FILE))

    expect(readBrowserIdentityModeRecord(userDataPath)).toEqual({
      state: 'unreadable',
      appliedMode: 'native',
      configuredMode: null,
      explicitSelection: null,
      migrationNoticePending: null
    })
  })
})
