import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getEnvironmentStorePath } from '../../../shared/runtime-environment-store-records'
import { readSavedRuntimeEnvironmentIds } from './runtime-environment-saved-ids'

describe('readSavedRuntimeEnvironmentIds', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'quirky-saved-ids-'))
  })
  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('reads a never-written registry as empty only when asked to', () => {
    expect(readSavedRuntimeEnvironmentIds(userDataPath)).toBeNull()
    expect(readSavedRuntimeEnvironmentIds(userDataPath, { requireStoreFile: false })).toEqual(
      new Set()
    )
  })

  it('still cannot prove removals from a crash-zeroed registry', () => {
    writeFileSync(getEnvironmentStorePath(userDataPath), '\0\0\0\0')

    expect(readSavedRuntimeEnvironmentIds(userDataPath, { requireStoreFile: false })).toBeNull()
  })
})
