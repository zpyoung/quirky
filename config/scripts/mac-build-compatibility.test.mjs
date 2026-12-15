import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { createMacBuildCompatibility } = require('./mac-build-compatibility.cjs')

describe('mac build compatibility metadata', () => {
  it('binds version, commit, and architecture into the packaged contract', () => {
    expect(
      createMacBuildCompatibility({
        version: '1.2.3-local.1',
        commit: 'abc123',
        architecture: 'arm64'
      })
    ).toMatchObject({
      formatVersion: 1,
      appId: 'com.zpyoung.quirky',
      buildId: '1.2.3-local.1-abc123-arm64',
      version: '1.2.3-local.1',
      commit: 'abc123',
      stateSchemaVersion: 1,
      platform: 'darwin',
      architecture: 'arm64'
    })
  })

  it.each(['x64', 'universal'])('rejects new %s metadata', (architecture) => {
    expect(() =>
      createMacBuildCompatibility({ version: '1.2.3', commit: 'abc123', architecture })
    ).toThrow(/requires Apple silicon/i)
  })
})
