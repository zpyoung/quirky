import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const electronBuilderConfig = require('../electron-builder.config.cjs')
const { FileMatcher } = require('app-builder-lib/out/fileMatcher')
const { copyPackagedTranscribeCpp } = require('../packaged-transcribe-cpp.cjs')

describe('electron-builder speech resources', () => {
  it('refuses to package a macOS speech engine with a missing dependency by default', () => {
    const missingPackage = (name) => {
      throw new Error(`Missing ${name}`)
    }
    expect(() => copyPackagedTranscribeCpp(missingPackage, '/unused', 'darwin', 'arm64')).toThrow(
      /Cannot package transcribe-cpp for darwin-arm64/
    )
  })

  it('leaves a packaging fixture alone when it explicitly opts out of missing speech packages', async () => {
    const resourcesDir = await mkdtemp(join(tmpdir(), 'quirky-packaged-speech-'))
    try {
      const readPackage = (name) => {
        if (name === 'transcribe-cpp') {
          return { name, packageDir: join(resourcesDir, 'binding') }
        }
        throw new Error(`Missing ${name}`)
      }
      copyPackagedTranscribeCpp(readPackage, resourcesDir, 'darwin', 'arm64', {
        allowMissingForTests: true
      })
      expect(await readdir(resourcesDir)).toEqual([])
    } finally {
      await rm(resourcesDir, { recursive: true, force: true })
    }
  })

  it('keeps the speech engine out of app.asar and requires macOS 13.4', () => {
    expect(electronBuilderConfig.mac.minimumSystemVersion).toBe('13.4')

    const matcher = new FileMatcher('/app', '/dest', (value) => value, electronBuilderConfig.files)
    matcher.prependPattern('**/*')
    const isPacked = matcher.createFilter()
    const stat = { isDirectory: () => false }
    for (const packageName of [
      'transcribe-cpp',
      '@transcribe-cpp/darwin-arm64-metal',
      '@transcribe-cpp/darwin-x64-cpu',
      'koffi',
      '@koromix/koffi-darwin-arm64'
    ]) {
      expect(isPacked(`/app/node_modules/${packageName}/index.js`, stat)).toBe(false)
    }
    expect(isPacked('/app/node_modules/ws/index.js', stat)).toBe(true)
  })
})
