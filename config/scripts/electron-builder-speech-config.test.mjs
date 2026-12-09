import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const electronBuilderConfig = require('../electron-builder.config.cjs')
const { FileMatcher } = require('app-builder-lib/out/fileMatcher')

describe('electron-builder speech resources', () => {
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
