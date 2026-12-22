import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { nodeFileContentsEqualSync } from './node-file-content-equality'

const roots: string[] = []

function createFile(contents: string): string {
  const root = mkdtempSync(join(tmpdir(), 'quirky-file-content-equality-'))
  roots.push(root)
  const filePath = join(root, 'owned-launcher')
  writeFileSync(filePath, contents)
  return filePath
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('Node file content equality', () => {
  it('compares UTF-8 content without changing its bytes', () => {
    const filePath = createFile('launch 🐋\n')

    expect(nodeFileContentsEqualSync(filePath, 'launch 🐋\n')).toBe(true)
    expect(nodeFileContentsEqualSync(filePath, 'different\n')).toBe(false)
  })

  it('rejects a large sparse replacement from metadata without reading its payload', () => {
    const filePath = createFile('owned launcher\n')
    truncateSync(filePath, 256 * 1024 * 1024)

    expect(nodeFileContentsEqualSync(filePath, 'owned launcher\n')).toBe(false)
  })
})
