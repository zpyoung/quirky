import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { quirkydDataRootIsOnLocalDisk } from './quirkyd-data-root-locality'

describe('quirkydDataRootIsOnLocalDisk', () => {
  it.runIf(process.platform === 'linux' || process.platform === 'darwin')(
    'recognises a local temp directory, and refuses a path it cannot inspect',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'quirkyd-locality-'))
      try {
        expect(quirkydDataRootIsOnLocalDisk(root)).toBe(true)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
      expect(quirkydDataRootIsOnLocalDisk(join(root, 'missing'))).toBe(false)
    }
  )
})
